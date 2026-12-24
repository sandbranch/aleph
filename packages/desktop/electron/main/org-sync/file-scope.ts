// A few of the folder's files rendered alone from the index (EA12a,
// docs/plans/ea12-the-folder-of-org-files.md, §2, the idle check).
//
// A full render reads the whole index: 1.3 s at 100,000 blocks, on the main
// process. The idle check asks only for the files the saves wrote since it
// last ran. Each file's blocks are found from its node down, as the writer's
// walk (`serializeFolder`) finds them: through each list, into a row whose
// heading the file writes, and no further into a row written as a placement
// line, or one that starts a file of its own. The model then reads those
// blocks, with what their text reads from elsewhere (`loadFiles`), and
// `serializeFiles` renders them with the writer's own walk.
//
// A shape the walk can't scope exactly returns null, and the caller renders
// the folder whole: two years or two months under one heading, an anchor
// placed below Root, a path the layout doesn't name.

import type { Database, Statement } from 'better-sqlite3'
import {
  ANCHOR_FILE,
  ANCHOR_IDS,
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  HOME_FILE,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
  libraryFile,
  monthFile,
  serializeFiles,
  yearFile,
  CutSet,
  CutTrace,
  HeadingCut,
  type FileRequest,
} from '@aleph/org'
import { readMonthHeading, readYearHeading, zonedInstant, present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { SerializeModel, globalsChanged, liveDefinitionIds, readGlobals, type FileScope, type Globals } from './serialize-data.js'
import { readIndexZone } from '../org-file-state.js'
import { TextParts, type OrgText } from './text-parts.js'

export type { OrgText } from './text-parts.js'

const ANCHORS = new Set<string>(ANCHOR_IDS)
const YEAR_FILE = /^calendar\/(\d{4})\.org$/u
const MONTH_FILE = /^calendar\/(\d{4})-(\d{2})\.org$/u
const LIBRARY_FILE = /^library\/(-?\d+)-(\d{2})\.org$/u

/**
 * Whether a catch-up step renders the file at `path` by its pages (E107,
 * docs/plans/e107-catch-up-memory.md, decision 3): a Library month, the one
 * kind of file that grows with the workspace. Every other file stays small
 * at every size, and a step renders it whole.
 */
export function rendersByPages(path: string): boolean {
  return LIBRARY_FILE.test(path)
}

/** How the walk reads a block's list: as `writeChildren` writes it under that block. */
type Visit =
  /** A row, or a value its holder writes in full: its Properties outline first, then its children. */
  | 'row'
  /** A tag block or a definition: its children alone. */
  | 'children'
  /** The Tags anchor: each named tag block, in full. */
  | 'tags'
  /** The Properties anchor: each definition, and the rows beside them. */
  | 'properties'
  /** The Calendar: each year a file of its own. */
  | 'calendar'
  /** A year in a file of its own: each of its months a file too. */
  | 'year'
  /** The Library: every page in a month's file. */
  | 'library'

/** No exact scope: the caller renders whole. */
class Unscoped extends Error {}

/** A walk with no text to take subtrees from. */
const HOLDS_NONE = (): boolean => false

/** `setValueHeadings`' holder of the value `id`: its first live holder by id, the value itself aside. */
const firstHolderOf = (id: string): string =>
  'SELECT MIN(bp.block_id) FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id JOIN blocks b ON b.id = bp.block_id ' +
  `WHERE v.ref_block_id = ${id} AND bp.block_id != ${id} AND bp.block_id NOT IN (SELECT block_id FROM trash)`

/**
 * The files at `paths` as a full render writes them, each read and rendered
 * alone: a text, or null for a file the render writes nothing to. Null when
 * the files hold a shape the walk can't scope.
 */
export function renderFiles(db: Database, paths: Iterable<string>): Map<string, string | null> | null {
  try {
    return new FileScopeWalk(db).render([...paths])
  } catch (err) {
    if (err instanceof Unscoped) return null
    throw err
  }
}

interface Place {
  parent: string
  rowid: number
}

/**
 * What the writer's walk reads of the index, block by block: each block's
 * places, whether a place's parent reaches Root, and so each block's
 * canonical place (`SerializeModel.setCanonical`), read as asked.
 */
class IndexWalk {
  protected readonly reachable = new Set<string>([ROOT_BLOCK_ID])
  protected readonly unreachable = new Set<string>()
  protected readonly placesOf = new Map<string, Place[]>()
  protected readonly trashed = new Set<string>()
  protected defs: Set<string> | null = null
  private readonly childrenOf: Statement
  protected readonly rowOf: Statement
  protected readonly firstHolder: Statement
  /** The zone the index read the files' times in, which cuts the Library's months. */
  protected readonly zone: string

  constructor(protected readonly db: Database) {
    this.zone = readIndexZone(db)
    this.childrenOf = statement(db, 'SELECT block_id FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY position, rowid', { pluck: true })
    this.rowOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
    this.firstHolder = statement(db, firstHolderOf('?'), { pluck: true })
  }

  /** Whether the writer puts `id` under `parent` as a placement line: its canonical place is elsewhere. */
  protected elsewhere(id: string, parent: string): boolean {
    const canonical = this.canonical(id)
    return canonical !== undefined && canonical !== parent && !ANCHORS.has(id)
  }

  /**
   * `setCanonical`'s answer: a definition's is Properties; a block in
   * several reached places, the Library's, or else its first that isn't a
   * pin, a pin only when nothing else is reached (EA13d).
   */
  protected canonical(id: string): string | undefined {
    if (this.definitions().has(id)) return PROPERTIES_BLOCK_ID
    if (this.isTrashed(id)) return undefined
    const parents = this.reachedParents(id)
    if (parents.length <= 1) return undefined
    return parents.includes(LIBRARY_BLOCK_ID) ? LIBRARY_BLOCK_ID : (parents.find(p => p !== FAVORITES_BLOCK_ID) ?? parents[0])
  }

  /** The parents of `id`'s places that the walk reaches, in the order the places were made. */
  protected reachedParents(id: string): string[] {
    return this.places(id).map(p => p.parent).filter(p => this.reaches(p))
  }

  /** Each of `ids`' places, read once, with whether each place's parent reaches Root. */
  protected readPlaces(ids: readonly string[]): void {
    const wanted = ids.filter(id => !this.placesOf.has(id))
    if (wanted.length === 0) return
    const json = JSON.stringify(wanted)
    for (const id of wanted) this.placesOf.set(id, [])
    for (const r of statement(
      this.db,
      'SELECT block_id, parent_id, rowid FROM placements WHERE parent_id IS NOT NULL AND block_id IN (SELECT value FROM json_each(?)) ORDER BY rowid',
    ).all(json) as Array<{ block_id: string; parent_id: string; rowid: number }>) {
      present(this.placesOf.get(r.block_id)).push({ parent: r.parent_id, rowid: r.rowid })
    }
    for (const id of statement(this.db, 'SELECT block_id FROM trash WHERE block_id IN (SELECT value FROM json_each(?))', { pluck: true }).all(
      json,
    ) as string[]) {
      this.trashed.add(id)
    }
    const parents = new Set<string>()
    for (const id of wanted) for (const p of present(this.placesOf.get(id))) parents.add(p.parent)
    this.settleReach([...parents])
  }

  /** `id`'s places, read once. */
  protected places(id: string): Place[] {
    const known = this.placesOf.get(id)
    if (known !== undefined) return known
    this.readPlaces([id])
    return present(this.placesOf.get(id))
  }

  protected isTrashed(id: string): boolean {
    this.places(id)
    return this.trashed.has(id)
  }

  /** The writer's `reachable`: Root, a live block placed under one that is, or a value with no place whose first live holder is (#1930). */
  protected reaches(id: string): boolean {
    if (this.reachable.has(id)) return true
    if (this.unreachable.has(id)) return false
    this.settleReach([id])
    return this.reachable.has(id)
  }

  private settleReach(ids: readonly string[]): void {
    const open = ids.filter(id => !this.reachable.has(id) && !this.unreachable.has(id))
    if (open.length === 0) return
    const reached = new Set(
      statement(
        this.db,
        'WITH RECURSIVE up(start, id) AS (SELECT value, value FROM json_each(@open) ' +
          'UNION SELECT up.start, p.parent_id FROM up JOIN placements p ON p.block_id = up.id ' +
          'WHERE up.id != @root AND p.parent_id IS NOT NULL AND up.id NOT IN (SELECT block_id FROM trash) ' +
          `UNION SELECT up.start, (${firstHolderOf('up.id')}) FROM up WHERE up.id != @root AND up.id NOT IN (SELECT block_id FROM trash) ` +
          'AND NOT EXISTS (SELECT 1 FROM placements q WHERE q.block_id = up.id AND q.parent_id IS NOT NULL)) SELECT DISTINCT start FROM up WHERE id = @root',
        { pluck: true },
      ).all({ open: JSON.stringify(open), root: ROOT_BLOCK_ID }) as string[],
    )
    for (const id of open) (reached.has(id) ? this.reachable : this.unreachable).add(id)
  }

  protected definitions(): Set<string> {
    return (this.defs ??= new Set(liveDefinitionIds(this.db)))
  }

  protected children(id: string): string[] {
    return this.childrenOf.all(id) as string[]
  }

  protected content(id: string): string {
    return (this.rowOf.get(id) as string | undefined) ?? ''
  }
}

/**
 * Where the index's blocks are written in the folder (EA12a's reload by
 * file, `./reload.ts`): the file each block's heading is in, and the file
 * each of its places is written in, as a full render cuts them. Null for a
 * block no file writes as a heading: trashed, under the trash only, a
 * value written on its line, or gone.
 */
export class IndexFiles extends IndexWalk {
  private readonly headings = new Map<string, string | null>()

  /** The file each of `ids`' headings is in, their places read in one statement (E107). */
  headingFiles(ids: readonly string[]): Array<string | null> {
    this.readPlaces(ids)
    return ids.map(id => this.headingFile(id))
  }

  /** The file `id`'s heading is in. */
  headingFile(id: string, depth = 0): string | null {
    const known = this.headings.get(id)
    if (known !== undefined) return known
    const file = this.findHeading(id, depth)
    this.headings.set(id, file)
    return file
  }

  /** The files each of `id`'s places is written in, reached or not: a parent no file writes gives none. */
  placeFiles(id: string): string[] {
    const files = new Set<string>()
    for (const p of this.places(id)) {
      const file = this.placeFile(id, p.parent)
      if (file !== null) files.add(file)
    }
    return [...files]
  }

  /** Each of `id`'s places: the parent, and the file its line is written in. */
  placeParents(id: string): Array<{ parent: string; file: string | null }> {
    return this.places(id).map(p => ({ parent: p.parent, file: this.placeFile(id, p.parent) }))
  }

  /** Whether one of `id`'s places is under the Library, whose place is its canonical one whatever their order. */
  inLibrary(id: string): boolean {
    return this.places(id).some(p => p.parent === LIBRARY_BLOCK_ID)
  }

  /** The file the line placing `id` under `parent` is in: the file `id` starts there, or the one `parent`'s heading is in. */
  private placeFile(id: string, parent: string): string | null {
    const own = this.fileStartedUnder(id, parent)
    if (own !== null) return own
    return parent === ROOT_BLOCK_ID ? HOME_FILE : this.headingFile(parent)
  }

  /** The file `id` starts when placed under `parent`: an anchor's, a Library page's month, a year's, a month's; null for none. */
  private fileStartedUnder(id: string, parent: string): string | null {
    if (parent === ROOT_BLOCK_ID) return ANCHOR_FILE.get(id) ?? null
    if (parent === LIBRARY_BLOCK_ID) return libraryFile((this.createdOf.get(id) as number | undefined) ?? 0, this.zone)
    if (parent === DAYS_BLOCK_ID) {
      const y = readYearHeading(this.content(id))
      return y === null || !this.firstDated(id, parent, other => readYearHeading(other) === y) ? null : yearFile(y)
    }
    // A month under a year that starts its own file.
    const year = this.reachedParents(parent).includes(DAYS_BLOCK_ID) ? readYearHeading(this.content(parent)) : null
    const y = year !== null && this.firstDated(parent, DAYS_BLOCK_ID, other => readYearHeading(other) === year) ? year : null
    if (y === null) return null
    const m = readMonthHeading(this.content(id))
    if (m?.y !== y) return null
    return this.firstDated(id, parent, other => {
      const read = readMonthHeading(other)
      return read !== null && read.y === y && read.m === m.m
    })
      ? monthFile(y, m.m)
      : null
  }

  /**
   * Whether `id` is the first of `parent`'s blocks living there whose heading
   * reads its date: the one whose file it is, as the writer's walk gives the
   * file to the first it reaches (`writeCalendarFile`).
   */
  private firstDated(id: string, parent: string, same: (content: string) => boolean): boolean {
    if (this.elsewhere(id, parent)) return false
    for (const child of this.children(parent)) {
      if (child === id) return true
      if (!this.elsewhere(child, parent) && same(this.content(child))) return false
    }
    return false
  }

  private findHeading(id: string, depth: number): string | null {
    if (depth > 256) return null
    if (this.definitions().has(id)) return 'properties.org'
    if (this.isTrashed(id) || this.rowOf.get(id) === undefined) return null
    const parents = this.reachedParents(id)
    if (parents.length === 0) {
      // Under a value's heading, which no place reaches: the walk writes it
      // in full there all the same.
      for (const p of this.places(id)) {
        const file = this.headingFile(p.parent, depth + 1)
        if (file !== null) return file
      }
      // A value with no place of its own, written in full in its first live
      // holder's Properties outline (docs/plans/fields-as-rows.md).
      if (this.places(id).length > 0) return null
      const holder = this.firstHolder.get(id, id) as string | null | undefined
      return holder === null || holder === undefined ? null : this.headingFile(holder, depth + 1)
    }
    const parent = this.canonical(id) ?? present(parents[0])
    return this.fileStartedUnder(id, parent) ?? (parent === ROOT_BLOCK_ID ? HOME_FILE : this.headingFile(parent, depth + 1))
  }

  private readonly createdOf = statement(this.db, 'SELECT created_at FROM blocks WHERE id = ?', { pluck: true })
}

/**
 * A file the writer keeps between saves (EA12b; by heading since EA15b,
 * docs/plans/ea15-the-budgets.md, part 1): its text as its last render left
 * it, cut by heading, and its walk with what the walk read from the index.
 * Each save hands it what the writes named, whether or not they reached it.
 * Its next render drops the subtrees those writes reached and the headings
 * above them, reads from the index those headings' rows and the lists they
 * write, and takes every other subtree from its text: a row moved in a page
 * of 50,000 reads the rows it changed and the lists above them.
 *
 * A file the writer doesn't hold starts from `base`, the text its last save
 * wrote (`LastWritten.rendered`), cut with no row read; one with none
 * renders whole, as the idle check renders it.
 *
 * A catch-up step in a Library month renders only the pages its holders are
 * in (E107, docs/plans/e107-catch-up-memory.md): the month keeps its text and
 * cut as its last render left them, and beside them each page rendered since
 * (`pages`). A page's text is the same alone or in its month, since a month
 * writes its pages one after another under the Library with nothing between
 * them. A save that takes the month as the steps left it takes it as its
 * parts, never joined (`taken`, `./text-parts.ts`): its file is written from
 * them a chunk at a time, and the pages stay beside the text, no longer
 * ahead. Anything that reads its text or cut, and any render, joins them
 * first (`fold`).
 */
export class HeldFile {
  private readonly walker: FileScopeWalk
  private pending = noChanges()
  /** The file's text at its last render, cut by heading; null for a file the folder doesn't hold, or one never rendered. */
  private cut: HeadingCut | null
  /** The month's pages rendered since its text, by their level-1 heading in `cut`, each with its text cut alone. */
  private readonly pages = new Map<number, { text: string; cut: HeadingCut }>()
  /** Each block a page's text holds, to that page's heading in `cut`. */
  private readonly pageOf = new Map<string, number[]>()
  /** The pages rendered since a save last took it: ahead of the folder (E107). */
  private readonly ahead = new Set<number>()
  /** Whether a step renders it by its pages (`rendersByPages`). */
  readonly byPages: boolean
  /** The small tables as its last render read them: a tag's or a definition's heading names other blocks by their text. */
  private globals: Globals | null = null
  /** The rows and lists the last render read from the index. */
  read = { rows: 0, lists: 0 }

  constructor(
    private readonly db: Database,
    readonly path: string,
    base: string | null = null,
  ) {
    this.walker = new FileScopeWalk(db)
    this.byPages = rendersByPages(path)
    this.cut = base === null ? null : new HeadingCut(base, LIBRARY_FILE.test(path) ? LIBRARY_BLOCK_ID : null)
    // A Library month's pages are its level-1 headings: a change to them
    // reaches the file, and a save that changes the Library's list reads
    // them again (`forget`).
    const pages = this.cut !== null && LIBRARY_FILE.test(path) ? this.cut.topLevel() : null
    if (pages !== null) this.walker.seedPages(path, pages)
  }

  /** The file's text at its last render, or null for a file the folder doesn't hold. */
  get text(): string | null {
    this.fold()
    return this.cut?.text ?? null
  }

  /** The last render's text, cut by heading; null with none. */
  get headings(): HeadingCut | null {
    this.fold()
    return this.cut
  }

  /** The length of its text, its pages joined in, without joining them. */
  get length(): number {
    const cut = this.cut
    if (cut === null) return 0
    let length = cut.text.length
    for (const [at, page] of this.pages) {
      const [start, end] = cut.range(at)
      length += page.text.length - (end - start)
    }
    return length
  }

  /** The characters of the pages rendered since a save last took it (E107). */
  get pagesAhead(): number {
    let chars = 0
    for (const at of this.ahead) chars += this.pages.get(at)?.text.length ?? 0
    return chars
  }

  /**
   * Its text as a save takes it after a step rendered it (E107): with pages
   * rendered since its text, its parts, which stay beside it, no longer
   * ahead; whole otherwise. Null for a file the folder doesn't hold.
   */
  taken(): OrgText | null {
    if (this.pages.size === 0) return this.text
    this.ahead.clear()
    return new TextParts(this.parts())
  }

  /** Whether its text, its pages joined in, writes `id` in full (`HeadingCut.carries`), without joining them. */
  carries(id: string): boolean {
    const cut = this.cut
    if (cut === null) return false
    if (this.pageOf.get(id)?.some(at => this.pages.get(at)?.cut.carries(id)) === true) return true
    return cut.carriesBeside(id, at => this.pages.has(at))
  }

  /** The spans of its text between the pages rendered since, and those pages, in order: its text, unjoined. */
  private parts(): string[] {
    const cut = this.cut
    if (cut === null) return []
    const parts: string[] = []
    let from = 0
    for (const [at, page] of [...this.pages].sort(([a], [b]) => a - b)) {
      const [start, end] = cut.range(at)
      parts.push(cut.text.slice(from, start), page.text)
      from = end
    }
    parts.push(cut.text.slice(from))
    return parts
  }

  /**
   * The pages of a Library month held with its text that hold a heading of
   * `id`, each with its text's length now (E107): what a step that renders
   * `id` renders. None for any other file.
   */
  pagesOf(id: string): Array<{ at: number; chars: number }> {
    const cut = this.cut
    if (!this.byPages || cut === null) return []
    return this.topsOf(id).map(at => {
      const page = this.pages.get(at)
      if (page !== undefined) return { at, chars: page.text.length }
      const [start, end] = cut.range(at)
      return { at, chars: end - start }
    })
  }

  /** Whether it holds no text: a file the folder doesn't hold, or one never rendered. */
  get empty(): boolean {
    return this.cut === null
  }

  /**
   * The pages rendered since its text joined into it, once: the text and
   * its cut, where every page kept its headings, with the block index as it
   * was (`HeadingCut.spliced`).
   */
  private fold(): void {
    if (this.pages.size === 0) return
    const cut = present(this.cut)
    const pages = [...this.pages].sort(([a], [b]) => a - b)
    this.cut = HeadingCut.spliced(
      cut,
      this.parts().join(''),
      pages.map(([at, page]) => ({ at, cut: page.cut })),
    )
    this.pages.clear()
    this.pageOf.clear()
    this.ahead.clear()
  }

  /** What a save's writes named, for the next render to read again. */
  heard(changes: WalkChanges): void {
    joinChanges(this.pending, changes)
  }

  /** How much the writes it hasn't rendered named: past a point, a fresh start costs less. */
  get owed(): number {
    return this.pending.blocks.size + this.pending.unreached.size
  }

  /**
   * The file as the index holds it now. Throws `Unscoped` for a shape the
   * walk can't scope (`renderHeld` catches it).
   */
  render(): string | null {
    this.fold()
    const changes = this.pending
    this.pending = noChanges()
    this.walker.forget(changes)
    const globals = readGlobals(this.db)
    const cut = this.cut
    if (cut !== null) {
      // What the writes named, and the headings above each: their text
      // holds it. A block the text doesn't hold (an empty date, an unnamed
      // tag, a row new to the file) has its parents' headings opened, where
      // it may be written now.
      const absent: string[] = []
      for (const id of changes.blocks) {
        if (cut.has(id)) cut.drop(id)
        else absent.push(id)
      }
      if (absent.length > 0) {
        for (const parent of statement(
          this.db,
          'SELECT DISTINCT parent_id FROM placements WHERE block_id IN (SELECT value FROM json_each(?)) AND parent_id IS NOT NULL',
          { pluck: true },
        ).all(JSON.stringify(absent)) as string[]) {
          cut.drop(parent)
        }
      }
      // A tag's or a definition's heading reads other blocks' text through
      // the small tables: those that changed since its last render.
      if (this.globals !== null) for (const id of globalsChanged(this.globals, globals)) cut.drop(id)
      else if (READS_GLOBALS.has(this.path)) cut.dropAll()
    }
    const { requests, scope } = this.walker.walk([this.path], cut === null ? undefined : (id, parent) => cut.holds(id, parent))
    this.globals = globals
    this.read = { rows: scope.blocks.size, lists: scope.parents.size }
    if (requests.length === 0) {
      this.cut = null
      return null
    }
    const model = SerializeModel.loadFiles(this.db, scope, globals)
    const trace = new CutTrace()
    const text =
      serializeFiles(model.data, requests, cut === null ? undefined : new Map([[this.path, cut]]), new Map([[this.path, trace]])).get(this.path) ?? null
    const request = present(requests[0])
    // The new text cut from what the render wrote and the cut it took from.
    this.cut = text === null ? null : HeadingCut.after(text, request.kind === 'library' ? LIBRARY_BLOCK_ID : request.nodeId, cut, trace)
    return text
  }

  /**
   * A catch-up step's render (E107): a Library month's by the pages its
   * writes reached, any other file whole. The characters it rendered, and
   * whether it went by pages. Throws `Unscoped` as `render` does.
   */
  renderStep(): { chars: number; byPages: boolean } {
    if (this.byPages && this.cut !== null) return this.renderPages()
    return { chars: this.render()?.length ?? 0, byPages: false }
  }

  /**
   * The month as the index holds it now, rendered by the pages its writes
   * reached: each rendered alone from the index, taking what stands of it
   * from its text, and kept beside the month's text (`pages`). The month
   * renders whole when what it heard changes what lies between pages: its
   * list of pages, the definitions, what reaches a block, a page new to it,
   * or a page whose id heads two of its level-1 headings.
   */
  private renderPages(): { chars: number; byPages: boolean } {
    const whole = () => ({ chars: this.render()?.length ?? 0, byPages: false })
    const changes = this.pending
    if (changes.library || changes.definitions || changes.unreached.size > 0) return whole()
    const cut = present(this.cut)
    // What the writes named, and the pages each is in: read and changed nothing yet.
    const globals = readGlobals(this.db)
    const named = new Set(changes.blocks)
    if (this.globals !== null) for (const id of globalsChanged(this.globals, globals)) named.add(id)
    const open = new Map<number, string[]>()
    const list = (at: number, id: string) => {
      const ids = open.get(at)
      if (ids === undefined) open.set(at, [id])
      else ids.push(id)
    }
    const absent: string[] = []
    for (const id of named) {
      const tops = this.topsOf(id)
      if (tops.length === 0) absent.push(id)
      else for (const at of tops) list(at, id)
    }
    if (absent.length > 0) {
      // A block the text doesn't hold opens its parents' pages, where it may be written now.
      for (const parent of statement(
        this.db,
        'SELECT DISTINCT parent_id FROM placements WHERE block_id IN (SELECT value FROM json_each(?)) AND parent_id IS NOT NULL',
        { pluck: true },
      ).all(JSON.stringify(absent)) as string[]) {
        // A page new to the month.
        if (parent === LIBRARY_BLOCK_ID) return whole()
        // A parent in no page is in another file.
        for (const at of this.topsOf(parent)) list(at, parent)
      }
    }
    for (const at of open.keys()) {
      const id = cut.idAt(at)
      if (id === null || cut.topIndex(id) !== at) return whole()
    }

    this.pending = noChanges()
    this.walker.forget(changes)
    this.globals = globals
    if (open.size === 0) {
      this.read = { rows: 0, lists: 0 }
      return { chars: 0, byPages: true }
    }
    const cutOf = (at: number): HeadingCut => this.pages.get(at)?.cut ?? cut
    for (const [at, ids] of open) for (const id of ids) cutOf(at).drop(id)
    // The cut that holds a subtree: the month's text, or a page rendered since.
    // The walk and every page's render ask the same, so a subtree is taken
    // from where it stands, whichever page it lies in now.
    const source = (id: string, parent: string): HeadingCut | null => {
      if (parent === LIBRARY_BLOCK_ID) return null
      if (cut.holds(id, parent)) return cut
      for (const at of this.pageOf.get(parent) ?? []) {
        const page = present(this.pages.get(at)).cut
        if (page.holds(id, parent)) return page
      }
      return null
    }
    const subtrees = new CutSet(source)
    const held = (id: string, parent: string): boolean => source(id, parent) !== null
    const tops = [...open.keys()].sort((a, b) => a - b)
    const pageIds = tops.map(at => present(cut.idAt(at)))
    const { scope } = this.walker.walk([this.path], held, pageIds)
    this.read = { rows: scope.blocks.size, lists: scope.parents.size }
    const model = SerializeModel.loadFiles(this.db, scope, globals)
    // A request a page, each with its own trace, all taking subtrees from the same cuts.
    const keyOf = (i: number) => `${this.path}#${String(pageIds[i])}`
    const requests: FileRequest[] = []
    const caches = new Map<string, CutSet>()
    const traces = new Map<string, CutTrace>()
    for (let i = 0; i < tops.length; i++) {
      const key = keyOf(i)
      requests.push({ path: key, kind: 'library', pages: [present(pageIds[i])] })
      caches.set(key, subtrees)
      traces.set(key, new CutTrace())
    }
    const texts = serializeFiles(model.data, requests, caches, traces)
    let chars = 0
    for (let i = 0; i < tops.length; i++) {
      const at = present(tops[i])
      const key = keyOf(i)
      const text = texts.get(key)
      if (text === null || text === undefined) throw new Unscoped()
      const pageCut = HeadingCut.after(text, LIBRARY_BLOCK_ID, subtrees, present(traces.get(key)))
      this.setPage(at, text, pageCut)
      chars += text.length
    }
    return { chars, byPages: true }
  }

  /** The level-1 headings of `cut` whose text, or whose page rendered since, holds a heading of `id`. */
  private topsOf(id: string): number[] {
    const tops = present(this.cut).topsOf(id).filter(at => this.pages.get(at)?.cut.has(id) ?? true)
    for (const at of this.pageOf.get(id) ?? []) if (!tops.includes(at)) tops.push(at)
    return tops
  }

  /** Page `at` rendered again as `text`, cut alone: it stands for that page's range of the month's text. */
  private setPage(at: number, text: string, cut: HeadingCut): void {
    const old = this.pages.get(at)
    if (old !== undefined) {
      for (const id of old.cut.blocks()) {
        const ats = this.pageOf.get(id)
        if (ats === undefined) continue
        const left = ats.filter(a => a !== at)
        if (left.length === 0) this.pageOf.delete(id)
        else this.pageOf.set(id, left)
      }
    } else present(this.cut).dropSubtree(at)
    this.pages.set(at, { text, cut })
    this.ahead.add(at)
    for (const id of cut.blocks()) {
      const ats = this.pageOf.get(id)
      if (ats === undefined) this.pageOf.set(id, [at])
      else ats.push(at)
    }
  }
}

/**
 * The files whose headings read the small tables by name (a tag's
 * `:EXTENDS:`, a Fields container's Required line, a definition's drawer):
 * a text of theirs the writer didn't render this session holds them as they
 * were then, so it renders whole from it.
 */
const READS_GLOBALS = new Set(['tags.org', 'properties.org'])

/**
 * Each of `files` as the index holds it now, or null when a file holds a
 * shape the walk can't scope: the caller renders the folder whole.
 */
export function renderHeld(files: readonly HeldFile[]): Map<string, string | null> | null {
  try {
    return new Map(files.map(file => [file.path, file.render()]))
  } catch (err) {
    if (err instanceof Unscoped) return null
    throw err
  }
}

/**
 * A catch-up step's render of each of `files` (`HeldFile.renderStep`): the
 * characters rendered, and how many files went by pages and how many whole.
 * Null when a file holds a shape the walk can't scope, as `renderHeld`.
 */
export function renderSteps(files: readonly HeldFile[]): { chars: number; byPages: number; whole: number } | null {
  try {
    const out = { chars: 0, byPages: 0, whole: 0 }
    for (const file of files) {
      const step = file.renderStep()
      out.chars += step.chars
      if (step.byPages) out.byPages++
      else out.whole++
    }
    return out
  } catch (err) {
    if (err instanceof Unscoped) return null
    throw err
  }
}

/**
 * What the writes since a kept walk's last named (EA12b): what it reads
 * again from the index.
 */
export interface WalkChanges {
  /** Blocks whose rows, places, values or lists changed. */
  blocks: Set<string>
  /** Blocks whose reach may have changed: under a block that moved, or into or out of the trash. */
  unreached: Set<string>
  /** The Library's list changed, or a page's time: each month's pages are read again. */
  library: boolean
  /** The definitions changed. */
  definitions: boolean
}

export function noChanges(): WalkChanges {
  return { blocks: new Set(), unreached: new Set(), library: false, definitions: false }
}

/** `into` with `more` added. */
function joinChanges(into: WalkChanges, more: WalkChanges): void {
  for (const id of more.blocks) into.blocks.add(id)
  for (const id of more.unreached) into.unreached.add(id)
  into.library ||= more.library
  into.definitions ||= more.definitions
}

class FileScopeWalk extends IndexWalk {
  /** Every block the files write, as a heading or a placement line, and the values they hold. */
  private readonly blocks = new Set<string>()
  /** The blocks whose lists are read. */
  private readonly parents = new Set<string>()
  private readonly valueHeadings = new Map<string, string[]>()
  private readonly visited = new Set<string>()
  /** Each block read ahead: its live list, the values it holds, whether it has a row. */
  private readonly lists = new Map<string, string[]>()
  private readonly valuesHeld = new Map<string, string[]>()
  private readonly rows = new Set<string>()
  /** The text of the blocks a walk reads it for: the Calendar's, the Tags', the Properties' lists. */
  private readonly texts = new Map<string, string>()
  /** Each Library month's pages, by its path. */
  private readonly pages = new Map<string, string[]>()
  /** The blocks the walk reaches next: the children of the lists read ahead that it writes in full. */
  private readonly ahead = new Set<string>()
  /** The values the blocks read ahead hold, read with the next level and walked no further. */
  private readonly aheadValues = new Set<string>()
  /**
   * The blocks whose children start files of their own: Root's anchors, the
   * Library's pages, the Calendar's years, a year's months. The walk reaches
   * those through a file's request alone, so nothing is read ahead into them.
   */
  private readonly filesUnder = new Set<string>([ROOT_BLOCK_ID, LIBRARY_BLOCK_ID, DAYS_BLOCK_ID])
  private readonly listsOf: Statement
  private readonly valuesOf: Statement
  private readonly rowsOf: Statement
  /**
   * Whether the text the last save wrote holds the subtree of a block under
   * a parent (EA15b): the walk stops there, reading nothing of it. None
   * outside a walk by heading.
   */
  private held: (id: string, parent: string) => boolean = HOLDS_NONE

  constructor(db: Database) {
    super(db)
    this.listsOf = statement(
      db,
      'SELECT parent_id AS parent, block_id AS child FROM placements WHERE parent_id IN (SELECT value FROM json_each(?)) ' +
        'AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY parent_id, position, rowid',
    )
    this.valuesOf = statement(
      db,
      'SELECT DISTINCT bp.block_id AS holder, v.ref_block_id AS ref FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
        'WHERE bp.block_id IN (SELECT value FROM json_each(?)) AND v.ref_block_id IS NOT NULL',
    )
    this.rowsOf = statement(db, 'SELECT id FROM blocks WHERE id IN (SELECT value FROM json_each(?))', { pluck: true })
  }

  /**
   * Read `id` with the walk's whole frontier: a statement each for their
   * lists, the values they hold and whether each has a row, where reading
   * each block as the walk reaches it took three. A month's file of 22,000
   * blocks rendered in 1.2 s and 121,000 statements that way; level by
   * level, in 0.63 s and 187.
   */
  private readAhead(id: string): void {
    const fresh = (b: string) => !this.lists.has(b)
    const deep = [...new Set([id, ...this.ahead])].filter(fresh)
    const batch = [...new Set([...deep, ...this.aheadValues])].filter(fresh)
    this.ahead.clear()
    this.aheadValues.clear()
    const json = JSON.stringify(batch)
    for (const b of batch) {
      this.lists.set(b, [])
      this.valuesHeld.set(b, [])
    }
    for (const r of this.listsOf.all(json) as Array<{ parent: string; child: string }>) present(this.lists.get(r.parent)).push(r.child)
    for (const r of this.valuesOf.all(json) as Array<{ holder: string; ref: string }>) present(this.valuesHeld.get(r.holder)).push(r.ref)
    for (const b of this.rowsOf.all(json) as string[]) this.rows.add(b)
    // The next level, each block with its places: a child written as a
    // placement line is read no further, and a value only as far as
    // `valueHeading` asks. A live block under a block that reaches Root
    // reaches it, as `list` says.
    for (const b of deep) if (this.reachable.has(b)) for (const kid of present(this.lists.get(b))) this.reachable.add(kid)
    const values = batch.slice(deep.length)
    this.readPlaces([...deep.flatMap(b => present(this.lists.get(b)).filter(kid => !this.held(kid, b))), ...values])
    for (const b of deep) {
      if (!this.filesUnder.has(b)) {
        for (const kid of present(this.lists.get(b))) if (fresh(kid) && !this.held(kid, b) && !this.elsewhere(kid, b)) this.ahead.add(kid)
      }
      for (const ref of present(this.valuesHeld.get(b))) if (fresh(ref)) this.aheadValues.add(ref)
    }
  }

  protected override children(id: string): string[] {
    if (!this.lists.has(id)) this.readAhead(id)
    return present(this.lists.get(id))
  }

  protected override content(id: string): string {
    let text = this.texts.get(id)
    if (text === undefined) this.texts.set(id, (text = super.content(id)))
    return text
  }

  /** Whether the index holds a row for `id`. */
  private hasRow(id: string): boolean {
    if (!this.lists.has(id)) this.readAhead(id)
    return this.rows.has(id)
  }

  render(paths: readonly string[]): Map<string, string | null> {
    const { requests, empty, scope } = this.walk(paths)
    const out = new Map<string, string | null>(empty.map(path => [path, null]))
    const model = SerializeModel.loadFiles(this.db, scope)
    for (const [path, text] of serializeFiles(model.data, requests)) out.set(path, text)
    return new Map(paths.map(path => [path, out.get(path) ?? null]))
  }

  /**
   * Walk the files at `paths` from their nodes: each one's request (`empty`
   * names those no node takes), and the scope a model of them reads. A walk
   * kept between saves reads again only what `forget` dropped. `held` names
   * the subtrees the files' texts hold (EA15b): the walk reads none of them.
   * `pages` names the pages of a Library month a catch-up step walks (E107).
   */
  walk(
    paths: readonly string[],
    held: (id: string, parent: string) => boolean = HOLDS_NONE,
    pages?: readonly string[],
  ): { requests: FileRequest[]; empty: string[]; scope: FileScope } {
    for (const set of [this.blocks, this.parents, this.visited, this.ahead, this.aheadValues]) set.clear()
    this.valueHeadings.clear()
    const requests: FileRequest[] = []
    const empty: string[] = []
    this.held = held
    try {
      for (const path of paths) {
        const request = this.request(path, pages)
        if (request === null) empty.push(path)
        else requests.push(request)
      }
    } finally {
      this.held = HOLDS_NONE
    }
    // The values the files' drawers write: `ownLine` reads their rows.
    for (const holder of [...this.parents]) {
      for (const ref of this.values(holder)) {
        this.blocks.add(ref)
        this.parents.add(ref)
      }
    }
    // Every block's places, and whether each place's parent reaches Root:
    // what its canonical place is read from.
    this.readPlaces([...this.blocks])
    return {
      requests,
      empty,
      scope: { blocks: this.blocks, parents: this.parents, reachable: this.reachable, valueHeadings: this.valueHeadings },
    }
  }

  /** A Library month's pages, as a text the writer wrote holds them, for its first walk. */
  seedPages(path: string, pages: string[]): void {
    this.pages.set(path, pages)
  }

  /** Drop what the writes changed from what the walk read, for its next walk to read again. */
  forget(changes: WalkChanges): void {
    for (const id of changes.blocks) {
      this.lists.delete(id)
      this.valuesHeld.delete(id)
      this.rows.delete(id)
      this.texts.delete(id)
      this.placesOf.delete(id)
      this.trashed.delete(id)
    }
    for (const id of changes.unreached) {
      this.reachable.delete(id)
      this.unreachable.delete(id)
    }
    this.reachable.add(ROOT_BLOCK_ID)
    if (changes.definitions) this.defs = null
    if (changes.library) this.pages.clear()
  }

  /**
   * A path's request, its blocks walked; null for a date's file no node
   * takes. `only`, for a Library month, names the pages walked: those a
   * catch-up step renders (E107).
   */
  private request(path: string, only?: readonly string[]): FileRequest | null {
    for (const [id, file] of ANCHOR_FILE) {
      if (file !== path) continue
      const roots = this.root()
      if (!roots.includes(id)) throw new Unscoped()
      // A row Root holds beside its anchors goes to Home's file.
      if (id === HOME_BLOCK_ID) {
        const seen = new Set<string>()
        for (const child of roots) {
          const anchorPath = ANCHOR_FILE.get(child)
          if (anchorPath !== undefined && !seen.has(anchorPath)) seen.add(anchorPath)
          else this.child(child, ROOT_BLOCK_ID)
        }
      }
      const visit: Visit =
        id === TAGS_BLOCK_ID ? 'tags' : id === PROPERTIES_BLOCK_ID ? 'properties' : id === DAYS_BLOCK_ID ? 'calendar' : id === LIBRARY_BLOCK_ID ? 'library' : 'row'
      this.visit(id, visit)
      return { path, kind: 'anchor', nodeId: id }
    }
    const year = YEAR_FILE.exec(path)
    if (year !== null) {
      const y = Number(year[1])
      const node = this.yearNode(y)
      if (node === null) return null
      this.visit(node, 'year', y)
      // Whether the year writes a file reads its months, and their days.
      for (const month of this.children(node)) {
        const m = readMonthHeading(this.content(month))
        if (m?.y !== y || this.elsewhere(month, node)) continue
        this.blocks.add(month)
        this.parents.add(month)
        for (const day of this.children(month)) {
          this.blocks.add(day)
          this.parents.add(day)
        }
      }
      return { path, kind: 'year', nodeId: node, year: y }
    }
    const month = MONTH_FILE.exec(path)
    if (month !== null) {
      const y = Number(month[1])
      const yearNode = this.yearNode(y)
      const node = yearNode === null ? null : this.monthNode(yearNode, y, Number(month[2]))
      if (yearNode === null || node === null) return null
      this.visit(node, 'row')
      return { path, kind: 'month', nodeId: node, yearId: yearNode }
    }
    const page = LIBRARY_FILE.exec(path)
    // Only the spelling `libraryFile` writes: another is a file the writer never makes.
    if (page !== null && path === `library/${Number(page[1])}-${String(page[2])}.org`) {
      this.root()
      let pages: readonly string[] | undefined = only ?? this.pages.get(path)
      if (pages === undefined) {
        const month = this.libraryMonth(Number(page[1]), Number(page[2]))
        this.pages.set(path, month)
        pages = month
      }
      const open = pages.filter(id => !this.held(id, LIBRARY_BLOCK_ID))
      this.readPlaces(open)
      for (const id of open) if (!this.elsewhere(id, LIBRARY_BLOCK_ID)) this.ahead.add(id)
      for (const id of pages) this.child(id, LIBRARY_BLOCK_ID)
      return { path, kind: 'library', pages }
    }
    throw new Unscoped()
  }

  /** Root's list, whose live blocks the walk reaches. */
  private root(): string[] {
    const roots = this.children(ROOT_BLOCK_ID)
    this.parents.add(ROOT_BLOCK_ID)
    for (const id of roots) {
      this.blocks.add(id)
      this.reachable.add(id)
    }
    return roots
  }

  /** The year under the Calendar whose file `y` names; null with none. */
  private yearNode(y: number): string | null {
    if (!this.root().includes(DAYS_BLOCK_ID)) throw new Unscoped()
    const years = this.list(DAYS_BLOCK_ID)
    let found: string | null = null
    for (const child of years) {
      const read = readYearHeading(this.content(child))
      if (read === null || this.elsewhere(child, DAYS_BLOCK_ID)) continue
      // Its months start files of their own.
      this.filesUnder.add(child)
      if (read !== y) continue
      if (found !== null) throw new Unscoped()
      found = child
    }
    return found
  }

  /** The month under `yearNode` whose file `y`-`m` names; null with none. */
  private monthNode(yearNode: string, y: number, m: number): string | null {
    let found: string | null = null
    for (const child of this.list(yearNode)) {
      const read = readMonthHeading(this.content(child))
      if (read?.y !== y || read.m !== m || this.elsewhere(child, yearNode)) continue
      if (found !== null) throw new Unscoped()
      found = child
    }
    return found
  }

  /** The Library's pages made in month `m` of `y`, in the home zone, in its order. */
  private libraryMonth(y: number, m: number): string[] {
    const start = zonedInstant(y, m, 1, 0, 0, this.zone)
    const end = m === 12 ? zonedInstant(y + 1, 1, 1, 0, 0, this.zone) : zonedInstant(y, m + 1, 1, 0, 0, this.zone)
    // The month's blocks by their time, then each one's Library place: the
    // Library's every page took 114 ms at 100,000 blocks. CROSS JOIN keeps
    // that order, which the planner, with no statistics, doesn't choose.
    return statement(
      this.db,
      'SELECT p.block_id FROM blocks b CROSS JOIN placements p ON p.block_id = b.id AND p.parent_id = ? ' +
        'WHERE b.created_at >= ? AND b.created_at < ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position, p.rowid',
      { pluck: true },
    ).all(LIBRARY_BLOCK_ID, start, end) as string[]
  }

  /**
   * `parent`'s live list, its blocks in the scope with their places read;
   * each reached when `parent` is. A block whose subtree the text holds is
   * left out of the scope.
   */
  private list(parent: string): string[] {
    const kids = this.children(parent)
    this.parents.add(parent)
    const open = kids.filter(kid => !this.held(kid, parent))
    this.readPlaces(open)
    for (const kid of kids) if (this.reachable.has(parent)) this.reachable.add(kid)
    for (const kid of open) this.blocks.add(kid)
    return kids
  }

  /** Walk `id`'s list, written as `visit` says. */
  private visit(id: string, visit: Visit, year?: number): void {
    if (this.visited.has(id)) return
    this.visited.add(id)
    this.blocks.add(id)
    if (visit !== 'children') {
      for (const ref of this.values(id)) this.valueHeading(ref, id)
    }
    if (visit === 'library') return
    const kids = this.list(id)
    if (visit === 'tags') {
      for (const tag of kids) if (!this.held(tag, id) && this.content(tag) !== '') this.visit(tag, 'children')
      return
    }
    if (visit === 'properties') {
      const defs = this.definitions()
      for (const child of kids) {
        if (defs.has(child) || this.held(child, id)) continue
        if (this.content(child).trim() === '' && this.children(child).length === 0) continue
        this.child(child, id)
      }
      for (const def of defs) if (!this.held(def, PROPERTIES_BLOCK_ID)) this.visit(def, 'children')
      return
    }
    // A date that starts a file of its own is that file's; two under one
    // heading read which is empty to know which takes it, beyond the walk.
    const dated: number[] = []
    for (const child of kids) {
      if (visit === 'calendar' && !this.elsewhere(child, id)) {
        const y = readYearHeading(this.content(child))
        if (y !== null) {
          dated.push(y)
          continue
        }
      }
      if (visit === 'year' && !this.elsewhere(child, id)) {
        const m = readMonthHeading(this.content(child))
        if (m !== null && m.y === year) {
          dated.push(m.m)
          continue
        }
      }
      this.child(child, id)
    }
    if (new Set(dated).size !== dated.length) throw new Unscoped()
  }

  /** A child the walk writes under `parent`: in full, or as a placement line, or whole from the text that holds it. */
  private child(id: string, parent: string): void {
    if (ANCHORS.has(id)) throw new Unscoped()
    // A live block under a block the walk reaches is reached.
    if (this.reachable.has(parent)) this.reachable.add(id)
    if (this.held(id, parent)) return
    this.blocks.add(id)
    if (this.elsewhere(id, parent)) return
    this.visit(id, 'row')
  }

  /**
   * A value `holder` holds, written in full in its Properties outline when it
   * has no place of its own and `holder` is its first live holder
   * (docs/plans/fields-as-rows.md): its heading, its outline and its rows.
   * The cut keys none of it under `holder` (a property heading stands
   * between), so its list is read whole.
   */
  private valueHeading(ref: string, holder: string): void {
    if (ref === holder || !this.hasRow(ref) || this.isTrashed(ref)) return
    if (this.places(ref).length > 0) return
    if (this.firstHolder.get(ref, ref) !== holder) return
    const list = this.valueHeadings.get(holder)
    if (list === undefined) this.valueHeadings.set(holder, [ref])
    else if (!list.includes(ref)) list.push(ref)
    this.visit(ref, 'row')
  }

  /** The values `holder`'s fields hold, as blocks. */
  private values(holder: string): string[] {
    if (!this.lists.has(holder)) this.readAhead(holder)
    return present(this.valuesHeld.get(holder))
  }

}
