import type { TagInverse, TagPartOf } from './tag-field-settings.js'
import type { TaskState } from '@aleph/shared'

/**
 * Everything the writer needs, already gathered.
 *
 * `packages/org` is pure, so assembling this from SQLite is the main
 * process's job (stage A3). Keeping the writer a pure function of this
 * struct is what makes byte-identity testable without a database.
 */

/**
 * A property definition as the writer needs it. The list is ordered by
 * `createdAt` ASC, which fixes the order of the Properties anchor's
 * synthesised children in the output file.
 *
 * Was a five-tuple; the value-mode declaration took it to seven fields,
 * which is past where positional reading stays honest.
 */
export interface PropertyDef {
  id: string
  name: string
  type: string
  multi: boolean
  /** `freeform` | `fixed`. Written only when `fixed`. */
  valuesMode: string
  /** Written only when false — absent means true, which is the default. */
  suggestSaved: boolean
  /** Its default (FD4), as the drawer holds it. Written only when set. */
  defaultValue?: string | null
  /** The system variable it shows live. Written only when set. */
  setBy?: string | null
  /** The name its values' nodes list the holders under. Written only when set, last. */
  inverseName?: string | null
  /** A holder is part of its value. Written only when on, last. */
  partOf?: boolean
  /** An empty value takes the row above's. Written only when on, after `partOf`. */
  fromParent?: boolean
  /** What a Date field shows: `day` or `time`. Written only when not `both`, after `fromParent`. */
  dateShow?: 'day' | 'time' | 'both'
  /** A heading per tag that differs from the field's (docs/plans/inverse-by-tag.md). Written only when any, after. */
  inverseFor?: readonly TagInverse[]
  /** A part-of switch per tag that differs from the field's. Written only when any, last. */
  partOfFor?: readonly TagPartOf[]
  createdAt: number
  /** The last edit; the created time when absent. */
  updatedAt?: number
}

/**
 * A property's values on one holder, as its Properties outline writes them
 * (docs/plans/fields-as-rows.md): a heading per property, a heading per value
 * under it.
 */
export interface PropertyValues {
  /** The definition, written `:PROPERTY:` on its heading; null for a key no definition names, which its title alone names. */
  property: string | null
  /** The heading's title: the definition's name, or the key as written. */
  name: string
  /**
   * Each value in order: its line, as a drawer wrote it (a link to its
   * node with its label, its node's own text where the node lives in that
   * line alone, or the text itself), and the node it names. A value whose
   * node the holder writes in full (`valueHeadings`) is that node's heading
   * instead of its line, and `own`, a label of the value's own that the
   * heading's text can't hold, its `:VALUE_LABEL:` (backlog #1862).
   */
  values: ReadonlyArray<readonly [line: string, ref: string | null, own?: string]>
}

/** A built row's keys in the file (docs/plans/built-text.md, D5). */
export interface BuiltRowKeys {
  /** The typed text, with its links and markup. */
  typed: string
  /** Building stopped on it: an edit outside Aleph changed its heading (D6). */
  stopped: boolean
  /** The building tag's name, while another tag with a formula is on the row too (D8). */
  by: string | null
}

export interface SerializeData {
  /**
   * The zone every time is written in, an IANA name: the workspace's home
   * zone, as the index read the files in it (docs/plans/home-time-zone.md);
   * the Mac's, for the clipboard.
   */
  zone: string
  /**
   * blockId -> [content, createdAtMs, updatedAtMs]. Trashed blocks are
   * absent. A missing updated time is the created time.
   */
  blocks: Map<string, readonly [string, number, number?]>
  /** blockId -> tags, already sorted ascending by byte order. */
  tags: Map<string, string[]>
  /** parentId -> child block ids, already in `position ASC` byte order. */
  children: Map<string, string[]>
  /** Every id reachable from an inline `[[id:` link or a property ref value. */
  linkedIds: Set<string>
  /** blockId -> canonical parentId. Only blocks with MORE than one placement. */
  clonedCanonical: Map<string, string>
  /** Placements with is_reference = 1, keyed by {@link placementKey}. */
  referencePlacements: Set<string>
  /**
   * holderId -> its properties that hold values, in the table's order:
   * written as its Properties outline (docs/plans/fields-as-rows.md).
   * Holders with none are absent.
   */
  propertyValues: Map<string, PropertyValues[]>
  /**
   * blockId -> the drawer keys of the tag fields hidden on it, written as
   * `:HIDDEN:` (docs/plans/p3-tag-changes-without-a-row-per-block.md).
   * Blocks with none are absent.
   */
  hiddenFields: Map<string, string[]>
  /**
   * blockId -> the Template rows taken out of it, each a link with the row's
   * text, written as `:TEMPLATE_DELETED:` (docs/plans/template-rows-you-delete.md).
   * Blocks with none are absent.
   */
  templateDeleted: Map<string, string[]>
  /**
   * blockId -> its other names, in order, written as `:ALIASES:`
   * (docs/plans/other-names.md). Blocks with none are absent. The tag and
   * definition writers synthesise their headings and write none.
   */
  aliases: Map<string, string[]>
  /** Synthesised children of the Properties anchor. */
  propDefs: PropertyDef[]
  /** [tag, [propertyId, propertyName][]] ordered by tag ASC then position ASC. */
  tagProps: Array<readonly [string, Array<readonly [string, string]>]>
  /** Fields-container block id -> the drawer keys of the fields marked required on it. */
  requiredByContainer: Map<string, string[]>
  blockKinds: Map<string, string>
  blockSearchQueries: Map<string, string>
  /**
   * A trail's question (TQ3, docs/plans/trail-queries.md): blockId -> its
   * `:FROM:` and `:TO:` lines' values, each a link, or the text a hand
   * wrote there.
   */
  trails: Map<string, { from: string; to: string }>
  /**
   * blockId -> its list's view (V1, docs/plans/views.md), as the drawer
   * lines' values: a field already named by its drawer key. Absent for a
   * list in your order, every row.
   */
  /** Where each block came from and who changed it last (`:ORIGIN:`, `:CHANGED_BY:`), when not typed by you. */
  origins: Map<string, { origin: string | null; changedBy: string | null }>
  /** Where each block was made, and each place's coordinates, radius and quiet (docs/plans/where-made.md). */
  places: Map<string, { madeAt: string | null; geo: string | null; radius: number | null; quiet: boolean }>
  /** What Aleph uses each tag or field for, `:ALEPH_ROLE:` (CLAUDE.md, rule 12): blockId -> role. */
  roles?: Map<string, string>
  views: Map<
    string,
    {
      sort: string | null
      group: string | null
      filter: string | null
      where?: string | null
      show: string | null
      layout?: string | null
      picture?: string | null
    }
  >
  /**
   * blockId -> its icon and its cover's file, `:ICON:` and `:COVER:`
   * (docs/plans/page-icons-and-covers.md): the emoji, and the path the
   * cover's link names. Blocks with neither are absent.
   */
  looks?: Map<string, { icon: string | null; cover: string | null }>
  /**
   * holderId -> the values it writes in full (docs/plans/fields-as-rows.md,
   * decisions 2 and 8): each a value block with no place of its own, its
   * heading in the holder's Properties outline with its rows under it, under
   * its first live holder by id. Every other holder writes it as a line.
   */
  valueHeadings: Map<string, string[]>
  /**
   * Code block id -> its header (C3): what follows `#+begin_src`, the
   * language first. A code block that names no language is absent.
   */
  codeHeaders: Map<string, string>
  /**
   * Quote block id -> its place in its PDF (MD2), `:NOTER_PAGE:` as
   * written. A quote block made by hand is absent.
   */
  clipPlaces: Map<string, string>
  /**
   * Block id -> the PDF it names (MD2b), `:NOTER_DOCUMENT:` as written: a
   * clipping's own, or an org-noter root's. A block with none is absent;
   * a row with clippings under it derives one at the save.
   */
  clipDocuments: Map<string, string>
  templateTags: Map<string, string>
  templateSources: Map<string, string>
  /** blockId -> its note (O6), normalised. Blocks with no note are absent. */
  notes: Map<string, string>
  /** blockId -> its task state (O8). Plain blocks are absent. */
  taskStates: Map<string, TaskState>
  /** blockId -> when it was done (O8b), epoch ms. Written as `CLOSED:`. */
  closedAt: Map<string, number>
  /**
   * blockId -> the rest of its planning line (`SCHEDULED: <…>`), written
   * after `CLOSED:` on the same line. Blocks with none are absent.
   */
  planning: Map<string, string>
  /** blockId -> when a repeating task was last done (DT3), written `:LAST_REPEAT:`. */
  lastRepeat: Map<string, number>
  /**
   * Tag block id -> its colour name (docs/plans/tag-colours.md). Written by
   * the tag-block writer alone; a tag with none is absent.
   */
  tagColors: Map<string, string>
  /**
   * Tag block id -> the names of the tags it extends, in order
   * (docs/plans/t7-tag-inheritance.md). Written by the tag-block writer
   * alone; a tag that extends none is absent.
   */
  tagExtends: Map<string, string[]>
  /**
   * Tag block id -> the name of the tag its blocks' new children take,
   * written `:CHILDREN:` after `:EXTENDS:`. Written by the tag-block writer
   * alone; a tag with none is absent.
   */
  tagChildren: Map<string, string>
  /**
   * Tag block id -> its task setting as drawer values, links already written
   * with their current labels (docs/plans/t9-tag-driven-tasks.md). Written by
   * the tag-block writer alone; a tag with no setting is absent.
   */
  tagTasks: Map<string, { mode: string; field: string | null; done: string | null; todo: string | null }>
  /**
   * Tag block ids whose tag joins every new clipping, written
   * `:CLIPPINGS: on` (Settings › PDFs). Written by the tag-block writer alone.
   */
  tagClippings: Set<string>
  /**
   * Tag block ids whose rows' text a formula builds, written
   * `:TEXT_BY: formula` (docs/plans/built-text.md, D1). Written by the
   * tag-block writer alone.
   */
  tagTextFormulas: Set<string>
  /**
   * A built row's keys (docs/plans/built-text.md, D5): blockId -> its typed
   * text with its links and markup, whether building stopped on it, and the
   * name of the tag that builds it while another tag with a formula is on it
   * too (null otherwise). Absent on a row no tag builds.
   */
  builtRows: Map<string, BuiltRowKeys>
  /** The lines before the first heading, each ending in a newline, or ''. */
  preamble: string
}

export function emptySerializeData(zone: string): SerializeData {
  return {
    zone,
    blocks: new Map(),
    tags: new Map(),
    children: new Map(),
    linkedIds: new Set(),
    clonedCanonical: new Map(),
    referencePlacements: new Set(),
    propertyValues: new Map(),
    hiddenFields: new Map(),
    templateDeleted: new Map(),
    aliases: new Map(),
    propDefs: [],
    tagProps: [],
    requiredByContainer: new Map(),
    blockKinds: new Map(),
    blockSearchQueries: new Map(),
    trails: new Map(),
    origins: new Map(),
    places: new Map(),
    roles: new Map(),
    views: new Map(),
    looks: new Map(),
    valueHeadings: new Map(),
    codeHeaders: new Map(),
    clipPlaces: new Map(),
    clipDocuments: new Map(),
    templateTags: new Map(),
    templateSources: new Map(),
    notes: new Map(),
    taskStates: new Map(),
    closedAt: new Map(),
    planning: new Map(),
    lastRepeat: new Map(),
    tagColors: new Map(),
    tagExtends: new Map(),
    tagChildren: new Map(),
    tagTasks: new Map(),
    tagClippings: new Set(),
    tagTextFormulas: new Set(),
    builtRows: new Map(),
    preamble: '',
  }
}

/**
 * Subtrees by placement (EA15b, docs/plans/ea15-the-budgets.md, part 1): a
 * placement's whole text, its own lines and every heading under it, stars
 * included, as the last save wrote it (`HeadingCut`, ./cut.ts). A save by
 * heading renders the placements its writes reached and takes every other
 * one from here, moved to the level it sits at now: a subtree it holds is
 * written with no fact of its blocks read.
 */
export interface SubtreeCache {
  /** The subtree of `blockId` under `parentId`, its first heading at `level`; undefined when it isn't held. */
  get(blockId: string, parentId: string, level: number): string | undefined
  /** Whether it holds the subtree of `blockId` under `parentId`: text the last save wrote, so not an empty date. */
  holds(blockId: string, parentId: string): boolean
  /** The rows of `parentId` as a save by runs writes them (#1977); undefined for a list written child by child. */
  rows?(parentId: string): HeldRows | undefined
}

/** A stretch of sibling subtrees a text holds one after another: the headings `from` up to `to` of its cut. */
export interface HeldRun {
  readonly from: number
  readonly to: number
  /** The run's text, its first heading at `level`. */
  text(level: number): string
}

/** A parent's rows as a save by heading writes them: a run taken whole from the text, or the id of a row to write. */
export type HeldRows = ReadonlyArray<HeldRun | string>

/**
 * What a render of one file wrote, heading by heading, in order (EA15b): the
 * cut of its text is made from it and the last cut (`HeadingCut.after`),
 * with no scan of the text. An index is into the file's parts, which join
 * into its text.
 */
export interface WriteTrace {
  /**
   * A heading rendered, its stars the part at `index`; a placement line isn't
   * `full`. A heading that is no block (a Properties outline's node, its
   * property headings, a value's line) has none, as a scan reads it
   * (`scanHeadings`).
   */
  heading(index: number, blockId: string | null, level: number, full: boolean): void
  /** The subtree of `blockId` under `parentId`, taken whole from the `SubtreeCache` as the part at `index`. */
  held(index: number, blockId: string, parentId: string, level: number): void
  /** A run of sibling subtrees taken whole from the text (`HeldRun`), as the part at `index`, its first heading at `level`. */
  run(index: number, run: HeldRun, level: number): void
  /** The file's parts, as they join into its text. */
  parts(parts: readonly string[]): void
}

/**
 * Key for `referencePlacements`. The Rust uses a `HashSet<(String, String)>`;
 * a JS `Set` of objects would compare by identity, so the pair is flattened
 * with a separator that cannot occur inside a UUID.
 */
export function placementKey(blockId: string, parentId: string): string {
  return `${blockId}|${parentId}`
}

/**
 * A heading of the trash file (EA4, docs/plans/ea4-trash-from-the-index.md):
 * a block in full with its rows under it, or the placement line of a block
 * written in full elsewhere. The desktop's walk of the trash decides which;
 * `serializeTrash` writes what it is given.
 */
export interface TrashNode {
  blockId: string
  /** What it sits under: the trash heading above it, or an entry's home. */
  parentId: string
  /** A placement line: the block is written in full elsewhere. */
  asLink: boolean
  /** A tag or a definition is written as one; a value that keeps children as a value's heading (FD5). */
  as: 'block' | 'tag' | 'definition' | 'value'
  /** A definition's own declaration, when `as` is 'definition'. */
  definition?: PropertyDef
  /** The trash's own drawer lines, last in the drawer: when it went, and the places it held. */
  marks: string[]
  children: TrashNode[]
}
