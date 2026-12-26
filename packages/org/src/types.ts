/**
 * The flat, document-order result of parsing an org file.
 *
 * No tree is built here — only a `level` (star count) per block. Folding this
 * into parent/child relationships and SQLite rows happens in the desktop main
 * process, because that stage is not a pure parse: it runs eleven repair
 * passes that mutate the database. See docs/plans/a1-org-spec/README.md.
 */
/** A tag block's task keys as read, each null when absent (T9). */
export interface OrgTagTask {
  mode: string | null
  field: string | null
  done: string | null
  todo: string | null
}

export interface OrgBlock {
  /** Star count. `* Root` is level 1. */
  level: number
  /**
   * Heading text with the supertag suffix already stripped. A code block's
   * (`:KIND: code`, C3) is its code: the lines of its source block.
   */
  content: string
  /**
   * A code block's header: what follows `#+begin_src`, the language first,
   * as written. Null when it names none, and on every other heading.
   */
  codeHeader: string | null
  /**
   * A clipping's place in its PDF (MD2): `:NOTER_PAGE:` as written,
   * org-noter's location. Null when the drawer has none, and on every
   * heading that is not a quote block (`:KIND: quote`).
   */
  clipPlace: string | null
  /**
   * `:NOTER_DOCUMENT:` as written (MD2b): the PDF a clipping came from, or
   * the document a heading names (an org-noter root; the row a clipping was
   * made under takes its PDF's path). Null when the drawer has none.
   */
  clipDocument: string | null
  /**
   * `:ORIGIN:`, where the block came from when it wasn't typed in Aleph
   * (docs/plans/mcp-and-api.md): `pasted`, `phone`, `mcp <app>`, each
   * followed by `, edited` once you edited it. Null for a block you typed.
   */
  origin: string | null
  /** `:CHANGED_BY:`, the app that last changed a block you wrote, until your next edit. */
  changedBy: string | null
  /** `:MADE_AT:`, the place node it was made in, as written (docs/plans/where-made.md). */
  madeAt: string | null
  /** `:GEO:` (a place's `lat,lon`), `:RADIUS:` (meters), `:QUIET:` (notes made inside record nothing). */
  geo: string | null
  radius: string | null
  quiet: boolean
  /**
   * `:ALEPH_ROLE:`, what Aleph uses a tag or a field for (CLAUDE.md, rule 12,
   * docs/plans/own-tags-and-fields.md): `places` on the tag every place
   * takes, `place-within` on the places' part-of field. Null for none.
   */
  role: string | null
  /**
   * `:PROPERTY:`, on a property heading under a node's Properties outline
   * (docs/plans/fields-as-rows.md): the definition's id. Null for none.
   */
  propertyOf: string | null
  /** From `:ID:`. Null when the drawer omits it, or there is no drawer. */
  id: string | null
  /**
   * `:ALIASES:`, the node's other names (docs/plans/other-names.md), in the
   * order written. Empty when there are none.
   */
  aliases: string[]
  /** From the trailing `  :a:b:` suffix, in file order. */
  tags: string[]
  /** Epoch ms from `:CREATED:`, or with none the minute its id holds (EA12c). Null with neither. */
  createdAt: number | null
  /** Epoch ms from `:UPDATED:`, the last edit. Null on absent or unparseable. */
  updatedAt: number | null
  /**
   * Raw drawer key/value pairs, reserved keys excluded, in file order.
   *
   * This MUST stay an ordered list of pairs rather than a map: repeated drawer
   * keys are the multi-value encoding, and a Record silently keeps only the
   * last value of each key.
   */
  properties: Array<[string, string]>
  /**
   * The ids its Properties outline named by a bare value line, one link with
   * no label (`[[id:X]]`), which `properties` holds as `[[id:X][]]`, as the
   * empty label it reads as. A load keeps a line naming no block as the text
   * it was typed as (#104); `[[id:X][]]` written out names an empty value
   * (#1830). Absent when it named none.
   */
  bareValueIds?: string[]
  /**
   * `:VALUE_LABEL:`, on a value's heading in a Properties outline: the
   * holder's value shows the node under a label of its own, which the
   * heading's text, the node's, can't hold (backlog #1862). Unescaped.
   * Absent when the value shows the node's name.
   */
  valueLabel?: string
  /** `:TYPE:`, property definitions only. */
  propType: string | null
  /** `:MULTI:`. Strict equality with the literal "true". */
  propMulti: boolean | null
  /** `:VALUES:`, property definitions only: `fixed` or `nodes`. Absent means `freeform`. */
  propValuesMode: string | null
  /** `:SUGGEST:`. Strict inequality with the literal "false"; absent means true. */
  propSuggest: boolean | null
  /**
   * `:DEFAULT:`, a definition's default (FD4, docs/plans/fields.md): `today`,
   * an option's link, or text, as written. Absent means none.
   */
  propDefault: string | null
  /** From `:SET_BY:`: the system variable a definition shows live. */
  propSetBy: string | null
  /**
   * `:INVERSE:`, the name a node a definition's values point at lists their
   * holders under (inverse relations, docs/plans/part-of-and-inverse.md).
   */
  propInverse: string | null
  /** `:PART_OF: t`: a holder of the definition's field is part of its value. */
  propPartOf: boolean
  /** `:FROM_PARENT: t`: an empty value takes the row above's (docs/plans/field-from-parent.md). */
  propFromParent: boolean
  /** `:DATE_SHOW:` `day` or `time`: what a Date field's cell shows; `both` when absent (docs/plans/date-display.md). */
  propDateShow: 'day' | 'time' | 'both'
  /** `:INVERSE_FOR:`: a heading per tag that differs from `:INVERSE:` (docs/plans/inverse-by-tag.md). */
  propInverseFor: TagInverse[]
  /** `:PART_OF_FOR:`: a part-of switch per tag that differs from `:PART_OF:`. */
  propPartOfFor: TagPartOf[]
  /**
   * `:REQUIRED:` on a Fields container, whitespace-separated: the drawer keys
   * of the required fields (`rating`).
   */
  requiredIds: string[]
  /**
   * `:HIDDEN:`, whitespace-separated: the drawer keys of the tag fields ×
   * took off this block (`status`, or `status@<id>` when two names share a
   * slug), docs/plans/p3-tag-changes-without-a-row-per-block.md. The loader
   * resolves them as it resolves a value's key.
   */
  hiddenKeys: string[]
  /**
   * `:TEMPLATE_DELETED:`, links to the rows of a tag's Template whose copies
   * you took out of this block, by their ids (docs/plans/template-rows-you-delete.md).
   * The broadcast leaves them out.
   */
  templateDeleted: string[]
  /** `:KIND:`. Empty string coerced to null. */
  kind: string | null
  /**
   * On a value's heading read from a Properties outline, whose `kind` is
   * `VALUE_HEADING_KIND`: the `:KIND:` its own drawer held, a formula
   * value's `formula` (FX4), which the index keeps. Absent on any other.
   */
  valueKind?: string | null
  /** `:QUERY:`. Raw JSON string, never parsed here. */
  queryJson: string | null
  /**
   * `:FROM:` and `:TO:`, a trail's question (TQ3, docs/plans/trail-queries.md):
   * each an `id:` link, as written; the loader reads them on a trail alone.
   */
  trailFrom: string | null
  trailTo: string | null
  /**
   * A list's view (V1, docs/plans/views.md): `:SORT:`, `:GROUP:`,
   * `:FILTER:` and `:SHOW:` as written, read by the load, which resolves a
   * field's key as it resolves a value's.
   */
  viewSort: string | null
  viewGroup: string | null
  viewFilter: string | null
  /** A list's filter, `:FILTER_QUERY:`: its query's JSON (docs/plans/view-filter.md). */
  viewWhere: string | null
  viewShow: string | null
  /** `:LAYOUT:`, how the list lays its rows out (docs/plans/document-view.md). */
  viewLayout: string | null
  /**
   * `:CARD_PICTURE:`, where a card's picture comes from: `none`, or a
   * field's drawer key (`prop@<id>` for one in the trash), then `fit`
   * (docs/plans/page-icons-and-covers.md). Absent for the cover, cropped.
   */
  viewPicture: string | null
  /** `:NUMBERED:`, the rows under the list show their numbers (docs/plans/numbered-rows.md). */
  viewNumbered: string | null
  /**
   * `:ICON:`, the emoji drawn before the node's name, and `:COVER:`, the
   * picture across its page's top as written, a file link into `assets/`
   * (docs/plans/page-icons-and-covers.md). Read on any heading; the
   * loader parses the cover's link.
   */
  icon: string | null
  cover: string | null
  /** `:TEMPLATE_TAG:`. */
  templateTag: string | null
  /** `:TEMPLATE_SOURCE:`. */
  templateSourceId: string | null
  /**
   * `:COLOR:`, a tag block's colour (docs/plans/tag-colours.md): one of the
   * twelve names in `@aleph/shared`, validated by the loader. Read on any
   * heading, so the value is not validated here; the loader keeps it only on
   * a block directly under Tags, and the writer emits it only there.
   */
  color: string | null
  /**
   * `:EXTENDS:`, the tags a tag block extends (docs/plans/t7-tag-inheritance.md),
   * by name, in the order written. A tag's name has no spaces, so the list is
   * space-separated. Read on any heading; the loader keeps it only on a block
   * directly under Tags, and the writer emits it only there.
   */
  extends: string[]
  /**
   * `:CHILDREN:`, the tag a row made under a block carrying this tag takes
   * (TASKS.md, Properties & tags, 2026-10-18), by name. Read on any
   * heading; the loader keeps it only on a block directly under Tags, and
   * the writer emits it only there.
   */
  tagChildren: string | null
  /**
   * `:TASK:`, `:TASK_FIELD:`, `:TASK_DONE:`, `:TASK_TODO:`, a tag block's task
   * setting (docs/plans/t9-tag-driven-tasks.md), each as written: the mode
   * word, and the three links. Null when the heading carries none of them.
   * Read on any heading; the loader keeps it only on a block directly under
   * Tags, and the writer emits it only there.
   */
  tagTask: OrgTagTask | null
  /**
   * `:CLIPPINGS: on`, a tag block's setting that adds the tag to every new
   * clipping from a PDF (Settings › PDFs, TASKS.md 2026-10-18). Any other
   * value reads as off. Read on any heading; the loader keeps it only on a
   * block directly under Tags, and the writer emits it only there.
   */
  tagClippings: boolean
  /**
   * `:TEXT:`, a built row's typed text, with its links and markup, as
   * written (docs/plans/built-text.md, D5): '' when the key holds nothing,
   * which is an empty typed text. Null when the drawer has none.
   */
  typedText: string | null
  /** `:BUILT:`, the hash of the heading Aleph last built (D5, D6), as written. Null for none. */
  builtHash: string | null
  /**
   * `:TEXT_BY:` as written (D5, D8): `formula` on a tag whose text formula
   * builds its rows' text; on a row, `typed` once building stopped, or the
   * building tag as `#name`. Null for none.
   */
  textBy: string | null
  /**
   * The body lines under the heading, as the block's note (O6): unescaped and
   * normalised by `normalizeNote`. Empty when there are none.
   */
  note: string
  /**
   * The task keyword first on the heading (O8): `TODO` → 'todo', `DONE` →
   * 'done'. Null on a plain heading. Stripped from `content`.
   */
  task: TaskState | null
  /**
   * When the task was done (O8b), epoch ms, from a `CLOSED: [...]` line
   * directly under the heading. Null when there is none.
   */
  closedAt: number | null
  /**
   * The rest of Org's planning line: `SCHEDULED:` and `DEADLINE:` with their
   * timestamps, as written (`SCHEDULED: <2026-09-28 Mon>`). Kept for Emacs's
   * agenda and written back on the same line as `CLOSED:`. Null when there
   * is none.
   */
  planning: string | null
  /**
   * `:LAST_REPEAT:`, when a repeating task was last done, epoch ms: Emacs
   * writes it when a tick moves the task's dates on, and so does Aleph
   * (docs/plans/datetime.md, DT3). Null when there is none.
   */
  lastRepeat: number | null
  /**
   * `:TRASHED:`, when the block went to the trash, epoch ms: written in the
   * trash file alone (EA4, docs/plans/ea4-trash-from-the-index.md). Null
   * when there is none.
   */
  trashedAt: number | null
  /**
   * `:TRASHED_FROM:` and its `+` lines, each place a trashed block held, as
   * written (`./trash.ts` reads them). Empty when there are none.
   */
  trashedFrom: string[]
  /**
   * `:TRASHED_MENTION:` and its `+` lines, each a row a Delete everywhere
   * made plain text, with its text before (`./trash.ts` reads them), as
   * written, whole: a row's text may end in spaces. Empty when there are
   * none (docs/plans/restore-puts-links-back.md).
   */
  trashedMentions: string[]
  /** `:TRASHED_VALUE:` and its `+` lines, each a value a Delete everywhere gave a plain node, as written. */
  trashedValues: string[]
  /** `:TRASHED_FIELD:`, the row and the field a value's node left, as written; null when there is none. */
  trashedField: string | null
}

/**
 * A block with nothing but its heading's text, level and task: what the
 * parser starts each heading from, and what an outline paste and the trash's
 * placement lines read into.
 */
export function plainOrgBlock(content: string, level: number, task: OrgBlock['task'] = null): OrgBlock {
  return {
    level,
    content,
    codeHeader: null,
    clipPlace: null,
    clipDocument: null,
    origin: null,
    changedBy: null,
    madeAt: null,
    geo: null,
    radius: null,
    quiet: false,
    role: null,
    propertyOf: null,
    id: null,
    tags: [],
    createdAt: null,
    updatedAt: null,
    aliases: [],
    properties: [],
    propType: null,
    propMulti: null,
    propValuesMode: null,
    propSuggest: null,
    propDefault: null,
    propSetBy: null,
    propInverse: null,
    propPartOf: false,
    propFromParent: false,
    propDateShow: 'both',
    propInverseFor: [],
    propPartOfFor: [],
    requiredIds: [],
    hiddenKeys: [],
    templateDeleted: [],
    kind: null,
    queryJson: null,
    trailFrom: null,
    trailTo: null,
    viewSort: null,
    viewGroup: null,
    viewFilter: null,
    viewWhere: null,
    viewShow: null,
    viewLayout: null,
    viewPicture: null,
    viewNumbered: null,
    icon: null,
    cover: null,
    templateTag: null,
    templateSourceId: null,
    color: null,
    extends: [],
    tagChildren: null,
    tagTask: null,
    tagClippings: false,
    typedText: null,
    builtHash: null,
    textBy: null,
    note: '',
    task,
    closedAt: null,
    planning: null,
    lastRepeat: null,
    trashedAt: null,
    trashedFrom: [],
    trashedMentions: [],
    trashedValues: [],
    trashedField: null,
  }
}

/**
 * Drawer keys that are internal to Aleph and never surface as user properties.
 *
 * Case-SENSITIVE, deliberately. Because slugify lowercases, a user property
 * named "Type" serializes as `:type:` and correctly round-trips as a user
 * property. Lowercasing both sides of this comparison would silently delete
 * every value of any property named Type, Kind, Query, Multi, Sort or
 * Created.
 */
export const RESERVED_KEYS: readonly string[] = [
  'ID',
  'CREATED',
  'UPDATED',
  'ALIASES',
  'ORIGIN',
  'CHANGED_BY',
  'MADE_AT',
  'GEO',
  'RADIUS',
  'QUIET',
  'ALEPH_ROLE',
  // A property heading's definition, in a node's Properties outline
  // (docs/plans/fields-as-rows.md).
  'PROPERTY',
  'TYPE',
  'MULTI',
  'REQUIRED',
  'HIDDEN',
  'TEMPLATE_DELETED',
  'VALUES',
  'SUGGEST',
  'DEFAULT',
  'SET_BY',
  'INVERSE',
  'PART_OF',
  'FROM_PARENT',
  'DATE_SHOW',
  'INVERSE_FOR',
  'PART_OF_FOR',
  'KIND',
  'QUERY',
  'FROM',
  'TO',
  'SORT',
  'GROUP',
  'FILTER',
  'FILTER_QUERY',
  'SHOW',
  'LAYOUT',
  'CARD_PICTURE',
  'NUMBERED',
  // A node's look (docs/plans/page-icons-and-covers.md).
  'ICON',
  'COVER',
  'TEMPLATE_TAG',
  'TEMPLATE_SOURCE',
  'COLOR',
  'EXTENDS',
  'CHILDREN',
  'TASK',
  'TASK_FIELD',
  'TASK_DONE',
  'TASK_TODO',
  'CLIPPINGS',
  // A tag's text formula, and a built row's typed text and the hash of its
  // heading (docs/plans/built-text.md, D5).
  'TEXT_BY',
  'TEXT',
  'BUILT',
  'LAST_REPEAT',
  // A clipping's place, and the PDF it came from (MD2, MD2b,
  // docs/plans/media-figures.md): read as the block's own, and derived at
  // the save for a row with clippings under it, so neither is an ad-hoc
  // value.
  'NOTER_PAGE',
  'NOTER_DOCUMENT',
  // When a block went to the trash, and the places it held: the trash
  // file's own (EA4, docs/plans/ea4-trash-from-the-index.md).
  'TRASHED',
  'TRASHED_FROM',
  // What a Delete everywhere made plain, and the row and the field a value
  // left: the trash file's too (docs/plans/restore-puts-links-back.md).
  'TRASHED_MENTION',
  'TRASHED_VALUE',
  'TRASHED_FIELD',
  // A value's own label, on the node its holder writes in full in its
  // Properties outline, whose heading holds the node's text (backlog #1862).
  'VALUE_LABEL',
]

/**
 * The property keys Org gives a meaning, as Org 9.8.7 lists them:
 * `org-special-properties` (the keys Org computes, such as PRIORITY and
 * DEADLINE), `org-default-properties` (the keys it knows, such as CATEGORY
 * and VISIBILITY) and `org-effort-property`. Org compares keys without
 * case, so a user property named "priority" read back in Emacs would give
 * Org's value. Such a key, and one matching `RESERVED_KEYS` in any case, is
 * written `slug@<id>` (`propertyDrawerKey`; `docs/plans/emacs-org-file.md`,
 * change 7, your answer of 2026-10-08: the wider list).
 */
export const ORG_PROPERTY_KEYS: readonly string[] = [
  // org-special-properties
  'ALLTAGS', 'BLOCKED', 'CLOCKSUM', 'CLOCKSUM_T', 'CLOSED', 'DEADLINE', 'FILE', 'ITEM',
  'PRIORITY', 'SCHEDULED', 'TAGS', 'TIMESTAMP', 'TIMESTAMP_IA', 'TODO',
  // org-default-properties
  'ARCHIVE', 'CATEGORY', 'SUMMARY', 'DESCRIPTION', 'CUSTOM_ID', 'LOCATION', 'LOGGING',
  'COLUMNS', 'VISIBILITY', 'TABLE_EXPORT_FORMAT', 'TABLE_EXPORT_FILE', 'EXPORT_OPTIONS',
  'EXPORT_TEXT', 'EXPORT_FILE_NAME', 'EXPORT_TITLE', 'EXPORT_AUTHOR', 'EXPORT_DATE',
  'UNNUMBERED', 'ORDERED', 'NOBLOCKING', 'COOKIE_DATA', 'LOG_INTO_DRAWER', 'REPEAT_TO_STATE',
  'CLOCK_MODELINE_TOTAL', 'STYLE', 'HTML_CONTAINER_CLASS', 'ORG-IMAGE-ACTUAL-WIDTH',
  // org-effort-property
  'EFFORT',
]

/**
 * The kind of a value's heading (FD5, docs/plans/fields.md): a property
 * value that keeps children is written as a heading of this kind under the
 * block holding it, its children under it; the value stays on the
 * holder's drawer line. The heading is the value's block, with no place in
 * the outline: the kind is the file's, never the index's, which keeps the
 * kind the value's own drawer held (`OrgBlock.valueKind`).
 */
export const VALUE_HEADING_KIND = 'value'

/** `:KIND:` of a node's Properties outline (docs/plans/fields-as-rows.md). */
export const PROPERTIES_KIND = 'properties'

// The container kinds are defined in `@aleph/shared` (rule §3: the type is
// the contract, and both the main process and the renderer read these).
export { FIELDS_KIND, OPTIONS_KIND, TEMPLATE_KIND } from '@aleph/shared'

// So are the anchor ids. They were declared here too until a seventh anchor
// had to be added in four places at once — here, `@aleph/shared`,
// `db/seed.ts` and `org-sync/load.ts` — which is how a hardcoded uuid drifts.
// Re-exported so the main process can keep importing them from `@aleph/org`.
export {
  ROOT_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  DAYS_BLOCK_ID,
  TAGS_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  FAVORITES_BLOCK_ID,
} from '@aleph/shared'

import { ANCHOR_BLOCK_IDS } from '@aleph/shared'
import type { TaskState } from '@aleph/shared'
import type { TagInverse, TagPartOf } from './tag-field-settings.js'

/** Blocks that always get an `:ID:` drawer regardless of link status. */
export const ANCHOR_IDS: readonly string[] = [...ANCHOR_BLOCK_IDS]
