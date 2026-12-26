import type { Emphasis } from '../org-code.js'
import type { CalendarLevel } from '../calendar-names.js'
import type { DateShow } from '../date-value.js'
import type { BlockKind, PrimitiveType, TaskState } from './block.js'
import type { TagColorValue } from './tag-color.js'
import type { ViewLayout, ViewSortKey } from './view.js'

// The graph as the phone reads it (M2, docs/plans/m2-snapshot-and-captures.md):
// a snapshot the desktop writes whole into the workspace folder's `.aleph/`
// after its saves settle. The phone never reads the org file: a row's text
// comes as runs the desktop has already read, its rows in the order the
// desktop lists them, and a search node with the results the desktop finds.

/** The snapshot's name in the workspace folder's `.aleph/`. */
export const SNAPSHOT_FILE = 'snapshot.json'

/**
 * The blocks past which the desktop stops writing the snapshot (EA15b part
 * 13, E86, docs/plans/ea15-the-budgets.md). Built and written, the snapshot
 * holds about 2.4 MB of the heap a thousand blocks at its peak, in the heap
 * the main process shares with its threads: at a million blocks it ran that
 * heap out. At 400,000 its peak is about 1 GB. The phone keeps its last
 * snapshot and says why (`SNAPSHOT_STOPPED_FILE`). Goes with the snapshot
 * when M6 retires it.
 */
export const SNAPSHOT_MAX_BLOCKS = 400_000

/** The marker beside the snapshot, in `.aleph/`, while the desktop writes none. */
export const SNAPSHOT_STOPPED_FILE = 'snapshot-stopped.json'

/** What the marker holds: when it was written, the workspace's blocks then, and the limit they passed. */
export interface SnapshotStopped {
  version: 1
  writtenAt: number
  blocks: number
  limit: number
}

export interface GraphSnapshot {
  version: 1
  /** When it was written, in ms. */
  writtenAt: number
  /** The org file it was built from: its SHA-256, as the index records it. */
  orgSha256: string
  /**
   * The org file its search results were run on. `orgSha256`, unless a quit
   * wrote the outline after the last run (the quit can't wait for a search);
   * the next open then runs them again.
   */
  resultsSha256: string
  /** The outline's tops, and the pins in the sidebar's order. */
  roots: { home: string; library: string; calendar: string; tags: string; pinned: string[] }
  /** Each calendar day's id by its date, `2026-10-20`. */
  days: Record<string, string>
  /**
   * Each tag by its name, in Org form (`displayTagName` shows it). `fields`
   * lists the fields a node carrying it has (backlog #1774).
   */
  tags: Record<string, { id: string; color?: TagColorValue; extends?: string[]; fields?: SnapshotTagField[] }>
  /**
   * Each field by its definition's id. A key no definition names, kept as
   * Emacs wrote it, is `key:` and the key, typed as text. A Date field also
   * carries `dateShow`, what its cell shows of a value (docs/plans/date-display.md),
   * and `setBy` when Aleph fills it in from the node's own times (backlog #1774).
   * `label` is the name as the Mac's Properties table draws it (`formatPropertyName`),
   * which the phone's table shows; `name` stays as stored, for the headings the Mac
   * draws unchanged (backlog #1899).
   */
  fields: Record<string, { name: string; label: string; type: PrimitiveType; multi: boolean; dateShow?: DateShow; setBy?: SnapshotSetBy }>
  nodes: Record<string, SnapshotNode>
  /**
   * Each site's icon, by its site as a web link's address names it (its
   * host, `www.` off), a data URL, for the sites whose previews show; drawn
   * before each of the site's links (docs/plans/web-link-pill.md). Left out
   * when there are none.
   */
  siteIcons?: Record<string, string>
  /**
   * The page behind each web address the Mac shows a card for (a link's
   * preview, docs/plans/web-link-pill.md), by the address as the rows' `web`
   * runs name it: only the addresses a row of the snapshot holds. A reader
   * draws the card under each row holding the address. Left out when there
   * are none.
   */
  linkPreviews?: Record<string, SnapshotLinkPreview>
  /**
   * The tag each Calendar level gives its nodes (Settings › Calendar,
   * docs/plans/calendar-tags.md), by name, a key of `tags`: a level with none
   * is left out, and the key with it when no level has one. A day draws its
   * level's tag's Template rows from it, the day the snapshot holds no node
   * for too (backlog #1586).
   */
  calendarTags?: SnapshotCalendarTags
}

/** Each Calendar level's tag, by name. */
export type SnapshotCalendarTags = Partial<Record<CalendarLevel, string>>

/**
 * A web page as its card shows it on the Mac. A card with no `title` is a
 * page behind a sign-in, which the Mac shows by its address.
 */
export interface SnapshotLinkPreview {
  /** The page's title. */
  title?: string
  /** The site's own name (`og:site_name`); a reader shows the address's host when there is none. */
  siteName?: string
  /**
   * The page's picture as the card shows it, a copy the Mac shrank to the
   * card's size at three pixels a point: its path in the workspace folder,
   * `.aleph/link-pictures/` and a file name (`isLinkPicturePath`). Left out
   * for a page with no picture, one behind a sign-in, and one whose picture
   * the Mac couldn't shrink. The file can be missing for a while (it is
   * written again the next time the Mac shows the card): a reader then draws
   * the card without it.
   */
  picture?: string
}

/** Where the Mac keeps the cards' pictures it shrank, in the workspace folder (backlog #1788). */
export const LINK_PICTURES_DIR = '.aleph/link-pictures'

/**
 * Whether `path` names a card's picture: `.aleph/link-pictures/` and a file
 * name, with no folder below it, no `.` or `..` and nothing before it. The
 * snapshot is a file anyone can edit, so a reader opens no other path.
 */
export function isLinkPicturePath(path: unknown): path is string {
  if (typeof path !== 'string' || !path.startsWith(`${LINK_PICTURES_DIR}/`)) return false
  const name = path.slice(LINK_PICTURES_DIR.length + 1)
  return name !== '' && name !== '.' && name !== '..' && !/[/\\]/u.test(name)
}

/** A live block the outline reaches, or a field's value. */
export interface SnapshotNode {
  /** Its text as plain text: for search, and for a row with no markup. */
  title: string
  /** Its text as runs, only when it holds markup; a code block's code is one run. */
  runs?: SnapshotRun[]
  kind?: BlockKind
  /**
   * A code block's language, as the Mac colours it: the id of one of the
   * languages in `CODE_LANGUAGES` (`python`, `bash`, `xml` for HTML). Absent
   * when the block's header names none or names one the Mac doesn't colour,
   * which a reader draws as plain code.
   */
  codeLanguage?: string
  /**
   * A Date value's block, whose whole text is one Org stamp: the value string
   * (`2026-10-08`, `2026-10-08T14:00`, a range as two joined by `/`), so a
   * reader labels it as its field's `dateShow` says. `title` holds the label
   * the Mac draws with both.
   */
  date?: string
  /** A formula row's result as the Mac worked it out (FX2, docs/plans/fx2-formula-rows.md, 2.10). */
  formula?: SnapshotFormula
  note?: string
  task?: TaskState
  /** When a done task was ticked, in ms, to the minute as the file keeps it. */
  closedAt?: number
  /** In ms, to the minute as the file keeps them. */
  created: number
  updated: number
  /** By name, in Org form. */
  tags?: string[]
  /** Its other names (docs/plans/other-names.md). */
  aliases?: string[]
  /**
   * The fields holding a value, in the drawer's order: each value a node's
   * id, or its text when it has none. `section` is the heading the field
   * lists this node under on the page of a node a value names (backlog
   * #1801): its tag's heading for the field, the field's inverse name, or
   * `Parts`; none where it lists under "Appears as".
   */
  fields?: Array<{ field: string; values: string[]; section?: string }>
  /**
   * The rows under it as the desktop lists them: in its view's order, done
   * tasks left out when it hides them. `clone` draws the diamond: the row's
   * node shows whole in two or more places, a link-only row's included
   * (docs/plans/exact-clones.md).
   */
  rows?: Array<{ id: string; clone?: true }>
  /**
   * The rows under it that its view leaves out of `rows` (done tasks while
   * it hides them), by id, in the file's order. A list's structure holds
   * them still: a day's Template rows count a hidden copy as a copy
   * (backlog #1586), and a hidden row's place is here (backlog #1819).
   */
  hiddenRows?: string[]
  /**
   * A search node's results, in its order. On a formula node whose value is
   * a list of nodes (FX6, docs/plans/fx6-nodes-and-lists.md D30), the list's
   * first nodes that the snapshot holds, in the list's order.
   */
  results?: string[]
  /**
   * On a search node, what its search looks for, as one sentence of plain
   * words the Mac makes from its conditions (`searchLine`, backlog #1826):
   * "Lists the nodes tagged #idea." The phone shows it under the title.
   */
  searchLine?: string
  /** An orphan (O7): in the Library alone, tagged or not, with nothing naming it (since 2026-11-14). */
  orphan?: true
  /**
   * Where it was made, the place's id (docs/plans/where-made.md), when that
   * place is in the snapshot: a place's page lists its Made here from these.
   */
  madeAt?: string
  /**
   * Its places outside the Library and Favorites, each as its parent's id,
   * the oldest first (backlog #1801), under nodes the snapshot holds: on a
   * node with two or more of them. A node's one place is the list whose
   * `rows` or `hiddenRows` name it (backlog #1819). A page's "Cloned in"
   * reads them.
   */
  places?: string[]
  /**
   * A place's coordinates, latitude then longitude in degrees, as the Mac
   * keeps them (`:GEO:`, docs/plans/where-made.md): on a node the Mac treats
   * as a place on its map, whose page lists Made here (backlog #1801).
   */
  coordinates?: [number, number]
  /**
   * Its list's filter (docs/plans/view-filter.md), run by the Mac, as a
   * search node's results are: the rows under it show only where `shown`
   * names them, at every depth, until a list with a filter of its own, and
   * no further than the list's own rows when `ownRows`.
   */
  filter?: SnapshotFilter
  /**
   * How its rows lay out, when not as the outline (`:LAYOUT:`,
   * docs/plans/document-view.md): the phone reads a node in Document as the
   * desktop does, and draws a layout it lacks as the outline.
   */
  layout?: ViewLayout
  /**
   * What a node laid out as Cards draws on each card, as the Mac works it
   * out (backlog #1773): on a node whose `layout` is `cards` alone, keyed by
   * the ids of its `rows`, or of its `results` on a search node.
   */
  cards?: SnapshotCards
  /**
   * Its list's view (backlog #1778, #1803 for a plain list): what its rows,
   * or a search node's results, show besides their text, the heading where
   * a group starts, and what its view chip names. None when the view sets
   * none of it, or is the list's resting view.
   */
  view?: SnapshotView
  /**
   * Its icon, one emoji, and its page's cover, the picture's path in the
   * folder (`:ICON:`, `:COVER:`, docs/plans/page-icons-and-covers.md): none on a
   * node that takes neither (a tag, a field, a Calendar node, an image or
   * video node), whatever its drawer holds.
   */
  icon?: string
  cover?: string
  /**
   * The tags a Calendar level gives it (Settings › Calendar,
   * docs/plans/calendar-tags.md), by name: no chip shows them, and their
   * fields come before those of its `tags`, as the Mac lists them.
   */
  implied?: string[]
  /**
   * The fields its tags give that × took off it (P3), by definition id:
   * while one holds no value, it shows nowhere.
   */
  hidden?: string[]
  /**
   * On a copy of a tag's Template row, that row's id (`:TEMPLATE_SOURCE:`),
   * when the snapshot holds it: a day holding the copy draws no row for it
   * (backlog #1586).
   */
  templateSource?: string
  /**
   * The Template rows taken out of it (`:TEMPLATE_DELETED:`,
   * docs/plans/template-rows-you-delete.md), by id, those the snapshot holds:
   * a day draws none of them, nor the rows under them.
   */
  templateDeleted?: string[]
}

/**
 * The variable a field shows live, read only (docs/plans/system-variables.md):
 * the node's `created`, its `updated` for `edited`, its `closedAt` for `done`,
 * none while its task is open.
 */
export type SnapshotSetBy = 'created' | 'edited' | 'done'

const SNAPSHOT_SET_BY: readonly unknown[] = ['created', 'edited', 'done'] satisfies SnapshotSetBy[]

/** Whether `x` is a variable the snapshot names a field's `setBy` by; a new one waits until the phone can work its value out. */
export const isSnapshotSetBy = (x: unknown): x is SnapshotSetBy => SNAPSHOT_SET_BY.includes(x)

/**
 * A field a tag gives the nodes carrying it, in the order a node lists them:
 * the fields of the tags it extends first, then its own (`effectiveFieldIds`).
 * `required` when its nearest binding marks it so; never on a field Aleph or
 * a formula fills in.
 */
export interface SnapshotTagField {
  field: string
  required?: true
}

/**
 * A formula row's result as it shows at rest: its `name` when it has one, and
 * its `value` as the Mac shows it (grouped, in the workspace's marks), or its
 * `error` as a token and the words saying why. Never both a value and an error.
 *
 * A formula whose value is a list (FX6, docs/plans/fx6-nodes-and-lists.md
 * D30) carries the list in words as its `value`. A list of plain values has
 * its first items in `items`, each as the Mac shows it; a list of nodes has
 * them in the node's `results`. `more` counts the items the snapshot leaves
 * out. An empty list has neither.
 *
 * `links` names the nodes the formula's text links to, in the order it names
 * them, each once (backlog #1838): the snapshot carries no runs for a formula
 * row, so this is how a reader lists the row under each one's Mentioned in.
 */
export interface SnapshotFormula {
  name?: string
  value?: string
  error?: { token: string; words: string }
  items?: string[]
  more?: number
  links?: string[]
}

/** The most items of a formula's list a snapshot carries, and `read_node` gives an app (FX6, D30 and D31). */
export const SNAPSHOT_LIST_ITEMS = 200

/**
 * The first items of a formula's list as the keeper answers the snapshot's
 * build (FX6, D30): the nodes by id or the plain values as shown, with how
 * many items follow them.
 */
export type SnapshotList = { of: 'nodes'; ids: string[]; more: number } | { of: 'values'; items: string[]; more: number }

/**
 * A list's view as its drawer keeps it (`:SORT:`, `:GROUP:`, `:FILTER:`,
 * `:SHOW:`, docs/plans/views.md). The Mac has already sorted, grouped and
 * filtered the node's `rows`, or a search node's `results`, by it, so a
 * reader takes it for what each row shows, the heading where a group
 * starts, and the view chip's words. Each field is named by its
 * definition's id, one the snapshot's `fields` lists.
 */
export interface SnapshotView {
  /** What the rows are sorted by: their text, their times, or a field's value (`field`); `desc` when high to low. */
  sort?: { by: ViewSortKey; field?: string; desc?: true }
  /** The field the rows are grouped by: a heading stands where its first value changes. */
  group?: string
  /** Done tasks are left out of the rows. */
  hideDone?: true
  /**
   * The fields each row shows at the end of its line, in order, when
   * the view names them, empty when it names none. Left out for the
   * default: the sort's field, when it sorts by one (`shownFieldIds`).
   */
  show?: string[]
  /** A search's results each show their path above them, which a reader works out from the rows that hold each. */
  paths?: true
  /** The rows show their numbers, and the rows under those carry on from them (docs/plans/numbered-rows.md). */
  numbered?: true
}

/** The pictures and fields of a Cards list's cards, each by the id of a row the node holds. */
export interface SnapshotCards {
  /** The pictures show whole in their band, not cropped to fill it. */
  fit?: true
  /** A card's picture, the path in the folder; a card with none draws no band. */
  pictures?: Record<string, string>
  /** A card's fields, the ids of the fields it shows in order; a card with none shows none. */
  fields?: Record<string, string[]>
}

/** A filtered list as the Mac shows it: the rows its filter matches, each under its parents. */
export interface SnapshotFilter {
  /** The rows under the list its filter matches: the 3 of "Filtered: 3 of 12". */
  matched: number
  /** Every row under the list, at any depth: the 12. */
  total: number
  /** Each node under the list whose rows show any, by its id: the nodes of the rows it shows, in no order. */
  shown: Record<string, string[]>
  /**
   * The filter picks the list's own rows alone and the rows under each show
   * whole: the Library's (docs/plans/library-filter.md). `shown` then names
   * the list alone.
   */
  ownRows?: true
}

/**
 * A formula in a sentence as the Mac worked it out (FX5,
 * docs/plans/fx5-formulas-in-a-sentence.md 2.17): its `value` as the Mac
 * shows it, or its `error` as a token and the words saying why; neither
 * while it is still being worked out. Never both. `links`, as a formula
 * row's, the nodes it links to (backlog #1838), there from the build on.
 */
export type SnapshotRunFormula = Pick<SnapshotFormula, 'value' | 'error' | 'links'>

/**
 * One formula of a row's text as the keeper answers the snapshot's build:
 * its plain text, which is its run's `s`, and what the run takes. A run
 * takes it only while its text is still that one.
 */
export interface SnapshotInline {
  s: string
  formula: SnapshotRunFormula
}

/**
 * A stretch of a row's text: plain, inline code, or a link, with its emphasis
 * (E1). A formula in a sentence is a `text` run holding `formula`: its `s` is
 * the formula as plain text, which a reader that draws no value shows.
 */
export type SnapshotRun = { s: string; em?: Emphasis[] } & (
  | { t: 'text'; formula?: SnapshotRunFormula }
  | { t: 'code' }
  | { t: 'link'; id: string }
  | { t: 'web'; href: string }
  | { t: 'file'; path: string }
)
