// Every search node's results, kept current as the writes come (EA8,
// docs/plans/ea8-search-kept-current.md, §2 to §6).
//
// A search node's results are kept by its query as it resolves for the node
// ("this node" named by where it sits): the blocks the query matches, in its
// order, up to its limit and a margin past it, and whether more lie past
// them. Whether the outline reaches a block is asked as a node reads them
// (`liveAmong`): a move far above a block changes it, and no change set
// names the block. So is the node itself and the blocks above it, which it
// never lists, so the copies of one query share what is kept; a query whose
// window a node can't fill keeps a wider one.
//
// Each change set is re-tested against the queries it could change
// (`take`): the blocks it names, by one statement a query over those blocks
// alone. A query is reached by a node its changed blocks relate to, when it
// needs one (§4's keys), by a changed block it holds, which reaches every
// row that leaves, and otherwise always. A query whose clauses read the
// clock runs whole at its next ask, on the search thread (`search-runs.ts`),
// and so does one whose fields or tags changed whole, one past a block whose
// block a write changed (P5, docs/plans/p5-every-search-node-kept.md, §2),
// and one by meaning whose pool a semantic pass changed (`byMeaning`, §3).
// So does one with a clause on a field whose values name a block a write
// changed, once writing pauses (EA15b part 2, E22): the clause reads that
// node, and a node many values name re-tests none of its holders at each
// word typed in it.
//
// `take` also names the search nodes to read again: those whose results
// changed or hold a block that did, now, and those whose query no re-test
// keeps once writing pauses; `midnight` names those whose query reads the
// clock. `search-kept.test.ts` holds what is kept to a whole run after every
// write of a random walk.

import type { ChangeSet, FilterNode, SearchQuery } from '@aleph/shared'
import { DAYS_BLOCK_ID, editedIds, isBareKeyId, isThisNode, keptByRetest, meaningTexts, readsClock, present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { VIEW_READS_EDITED } from '../change-sets.js'
import { calendarBlockSql } from './calendar-blocks.js'
import type { Ctx, SearchesPort } from './context.js'
import { liveAmong } from './library-filing.js'
import { WriteHold } from './write-hold.js'
import {
  ABOVE_SQL,
  MEANING_POOL_LIMIT,
  compileQuery,
  matchBlocks,
  meaningCut,
  namedNodes,
  orderOf,
  retestBlocks,
  searchLimit,
  searchNodeAndAbove,
  walkSql,
  type CompiledQuery,
  type MeaningResolution,
  type SearchMatch,
} from './search.js'
import { searchHere } from './search-here.js'

/**
 * Rows kept past a query's limit: a node's read drops itself and the blocks
 * above it, and rows can leave a list with more past it before a whole run
 * fills it again.
 */
const MARGIN = 32

/** Queries kept at most; those asked least lately go first. */
const KEPT_QUERIES = 20_000

/**
 * The rows under a move a Descendant of re-tests, at most: past them, the
 * query runs whole at its next ask (EA8's "reaches far").
 */
const MOVED_ROWS = 2_000

/**
 * What a change set names that a kept query reads. `followers`: the holders
 * in `fields` named only because the label their value follows changed with
 * its node's name (EA15b part 2), which a clause reads from the node.
 */
export type SearchChanges = Pick<ChangeSet, 'blocks' | 'edited' | 'tags' | 'fields' | 'places' | 'lists' | 'refs' | 'queries' | 'globals' | 'all'> & {
  followers?: readonly string[]
}

/**
 * A query run whole by its blocks' own rows, its nodes named, off the main
 * process (`search-runs.ts`), with the pools its clauses by meaning resolved
 * to; null when it can't be.
 */
export type WholeRuns = (filter: FilterNode, limit: number, meaning: MeaningResolution | null) => Promise<SearchMatch[] | null>

/** The search nodes a change set's writes name: to read again now, and once writing pauses. */
export interface NamedNodes {
  now: string[]
  later: string[]
}

/** A whole run out, and what the writes changed since it began. */
interface Running {
  since: Set<string>
  /** Fields or tags changed whole: it runs again. */
  again: boolean
  /** What the query reads past the blocks it lists. */
  past: PastReads | null
  /** It has a clause that reads the nodes values name (`valueReadsOf`). */
  readsValues: boolean
  /** The texts its clauses by meaning ask for. */
  texts: readonly string[]
  done: Promise<Kept | 'nothing' | null>
}

/**
 * What a query reads past the blocks it lists (P5,
 * docs/plans/p5-every-search-node-kept.md, §2): the blocks its relations
 * name, by what a write must change of each to change the query's results
 * beyond the rows it re-tests.
 */
interface PastReads {
  /** Descendant of: the rows under each, which a move changes below the row that moved. */
  below: string[]
  /** Ancestor of: the blocks above each, which a move of it or of one of them changes. */
  above: string[]
  /** Linked from: the links of each, which a write to its text changes. */
  linkedFrom: string[]
  /** Part of: a chain of part-of values, which a change to any value, or a part's trash, may cut or join. */
  partOf: boolean
}

interface Kept {
  key: string
  compiled: CompiledQuery
  limit: number
  /** How many matches it holds at most: the limit and a margin, wider for a node that needs it. */
  window: number
  /** In the query's order: every match ordered at or before the last one, up to its window. */
  matches: SearchMatch[]
  /** Whether a match comes before another: the newest edit first, or closest first by meaning. */
  order: (a: SearchMatch, b: SearchMatch) => boolean
  /** The texts its clauses by meaning ask for, whose pools a semantic pass can change (P5, §3). */
  texts: readonly string[]
  /** More matches lie past the last one held. */
  full: boolean
  /** Writes came that no re-test keeps it through: it runs whole at its next ask. */
  stale: boolean
  /** The nodes a block must relate to for the query to take it; null when any block can. */
  anchors: ReadonlySet<string> | null
  /** Its clauses read a block's own rows and lists alone, so a re-test keeps it current. */
  retest: boolean
  /** What it reads past the blocks it lists, which a write can change though it names none of them. */
  past: PastReads | null
  readsFields: boolean
  readsTags: boolean
  /** The fields its clauses read through the nodes their values name (`valueReadsOf`). */
  valueFields: ValueReads
  asked: number
}

const IN = 'IN (SELECT value FROM json_each(?))'

/** The search nodes, bound as JSON, whose own view reads its rows' edited time (#1910). */
const VIEWS_READING_EDITED = `SELECT v.block_id FROM json_each(?) j CROSS JOIN block_views v ON v.block_id = j.value WHERE ${VIEW_READS_EDITED}`

/** What one `take` carries from step to step. */
interface TakeState {
  ctx: Ctx
  changes: SearchChanges
  now: Set<string>
  later: Set<string>
  touched: Set<string>
  /** The blocks whose edited time alone moved, none of them touched (#1910). */
  edited: string[]
  definitions: boolean
  tagSettings: boolean
  fieldsChanged: boolean
  movedBelow: string[]
  movedTooMany: boolean
}

/** The open workspace's kept search results. */
export class SearchKeeper implements SearchesPort {
  private readonly kept = new Map<string, Kept>()
  /** The queries that need a node, by it. */
  private readonly byAnchor = new Map<string, Set<Kept>>()
  /** The queries any block can enter, that a re-test keeps. */
  private readonly loose = new Set<Kept>()
  /** The queries holding a block, by it. */
  private readonly byMatch = new Map<string, Set<Kept>>()
  /** The whole runs out, by query. */
  private readonly running = new Map<string, Running>()
  /** The search nodes asked for each query, and each node's query, by key. */
  private readonly nodesOf = new Map<string, Set<string>>()
  private readonly keyOf = new Map<string, string>()
  /**
   * Each asking node and the blocks above it at its last ask, both ways: a
   * move above a node changes what it never lists, and its "this node".
   */
  private readonly aboveOf = new Map<string, Set<string>>()
  private readonly nodesBelow = new Map<string, Set<string>>()
  /**
   * Each asking node whose query reads "this day", and the day it read, both
   * ways (#1587): a day's heading rewritten changes the date its nodes read.
   */
  private readonly dayOfNode = new Map<string, string>()
  private readonly nodesOnDay = new Map<string, Set<string>>()
  /** One more each time the index is built again, which drops the runs out. */
  private generation = 0
  private clock = 0
  private readonly margin: number
  private readonly movedRows: number
  private readonly runs: WholeRuns | null
  /** Holds the thread's runs back while a large write of your own runs. */
  private readonly gate = new WriteHold()

  /**
   * `runs`: where a whole run goes, the search thread; without it, here.
   * `margin`: rows kept past a query's limit (a test keeps few, so lists fill).
   * `movedRows`: the rows under a move a Descendant of re-tests (a test
   * takes few, so moves past it run whole too).
   */
  constructor({ runs = null, margin = MARGIN, movedRows = MOVED_ROWS }: { runs?: WholeRuns | null; margin?: number; movedRows?: number } = {}) {
    this.runs = runs
    this.margin = margin
    this.movedRows = movedRows
  }

  /** No whole run starts on the search thread until a large write of your own ends (`WriteHold`). */
  hold(): void {
    this.gate.hold()
  }

  unhold(): void {
    this.gate.unhold()
  }

  /**
   * The node's results, as its query lists them, kept current; null for a
   * node with no query, or one whose list even a wider window can't fill.
   * A query by meaning lists as many as its root clause's count at most.
   */
  async ids(ctx: Ctx, nodeId: string, query: SearchQuery): Promise<string[] | null> {
    const here = searchHere(ctx, nodeId, query)
    const filter = here.query.filter
    if (filter === null) {
      this.register(nodeId, null)
      return null
    }
    this.placeDay(nodeId, here.dayId)
    const limit = Math.min(searchLimit(query), meaningCut(filter) ?? Infinity)
    const key = `${limit} ${JSON.stringify(filter)}`
    this.register(nodeId, key)
    const above = searchNodeAndAbove(ctx, nodeId)
    this.placeNode(nodeId, above)
    for (let widened = 0; ; widened++) {
      let kept = this.kept.get(key)
      if (kept === undefined || kept.stale) {
        const made = await this.run(ctx, key, filter, limit, kept?.window ?? limit + this.margin)
        if (made === 'nothing') return []
        if (made === null) return null
        kept = made
      }
      kept.asked = ++this.clock
      // What is kept leaves the reader the blocks the outline doesn't reach,
      // the node and the blocks above it, which it never lists.
      const candidates = kept.matches.filter((m) => !above.has(m.id)).map((m) => m.id)
      const reached = liveAmong(ctx.db, candidates)
      const ids = candidates.filter((id) => reached.has(id))
      if (!kept.full || ids.length >= limit) return ids.slice(0, limit)
      // The window ran short for this node: a wider one, run again.
      if (widened === 2) return null
      kept.window += limit - ids.length + this.margin
      this.unindex(kept, true)
    }
  }

  /**
   * How many results the node's query holds now, read in memory (FX3,
   * docs/plans/fx3-picking-and-pointing.md 2.3, a search node's count in the
   * formula picker): its matches kept current, less the node and the blocks
   * above it, up to its limit. Null when they aren't kept, are stale, or
   * the window held may be short of the limit. A block the outline doesn't
   * reach, which `ids` leaves out, is counted.
   */
  heldCount(nodeId: string): number | null {
    const key = this.keyOf.get(nodeId)
    const kept = key === undefined ? undefined : this.kept.get(key)
    if (kept === undefined || kept.stale) return null
    const above = this.aboveOf.get(nodeId)
    let n = 0
    for (const m of kept.matches) if (above?.has(m.id) !== true && ++n === kept.limit) return n
    return kept.full ? null : n
  }

  /**
   * A semantic pass changed the pools of `texts` (EA9,
   * docs/plans/ea9-semantic-index-by-change.md, §4): each kept query whose
   * clauses by meaning ask for one runs whole at its next ask, a run out
   * runs again, and their search nodes are named (P5, §3).
   */
  byMeaning(texts: readonly string[]): string[] {
    if (texts.length === 0) return []
    const asked = new Set(texts)
    const nodes = new Set<string>()
    for (const kept of this.kept.values()) {
      if (!kept.texts.some((text) => asked.has(text))) continue
      if (!kept.stale) this.unindex(kept, true)
      this.name(kept, nodes)
    }
    for (const running of this.running.values()) if (running.texts.some((text) => asked.has(text))) running.again = true
    return [...nodes]
  }

  /**
   * What a change set's writes changed, re-tested against every kept query
   * they could change; and the search nodes to read again.
   */
  take(ctx: Ctx, changes: SearchChanges): NamedNodes {
    const now = new Set<string>()
    const later = new Set<string>()
    const named = (): NamedNodes => ({ now: [...now], later: [...later] })
    // The index built again: every window reads everything.
    if (changes.all === true) {
      this.clear()
      return named()
    }
    this.nameWatchedNodes(changes, now)
    const definitions = changes.globals.includes('definitions')
    const tagSettings = changes.globals.includes('tag-settings')
    // A holder whose value follows its node changed with the node, which
    // the change set that changed it named (EA15b part 2).
    const followers = new Set(changes.followers ?? [])
    const fields = followers.size === 0 ? changes.fields : changes.fields.filter((id) => !followers.has(id))
    const touched = new Set<string>([...changes.blocks, ...changes.tags, ...fields, ...changes.places])
    for (const id of changes.lists) if (id !== null) touched.add(id)
    // A block whose edited time alone moved (#1910): the queries it could change test it again, as a touched block.
    const edited = editedIds(changes).filter((id) => !touched.has(id))
    if (touched.size === 0 && edited.length === 0 && !definitions && !tagSettings) return named()

    // A relation past its block (P5, §2): a write that changes what it reads
    // of that block runs it whole; the rows under a move enter or leave a
    // Descendant of, re-tested with the write's own rows.
    // A holder's tags pick the part-of switch its field answers to, where a
    // field sets one per tag (docs/plans/inverse-by-tag.md).
    const fieldsChanged =
      fields.length > 0 ||
      definitions ||
      (changes.tags.length > 0 && statement(ctx.db, 'SELECT EXISTS (SELECT 1 FROM tag_field_settings)', { pluck: true }).get() === 1)
    const { movedBelow, movedTooMany } = this.rowsMovedBelow(ctx, changes)
    const t: TakeState = { ctx, changes, now, later, touched, edited, definitions, tagSettings, fieldsChanged, movedBelow, movedTooMany }
    this.retestPastReads(t)
    const valued = this.retestValued(t)
    this.markRunsAgain(t, valued)
    if (touched.size === 0 && edited.length === 0) return named()
    this.retestReached(t)
    for (const id of now) later.delete(id)
    return named()
  }

  /**
   * A search node whose question or view changed, or whose rows did; and
   * one below a block that moved, whose "this node" and what it never
   * lists move with it.
   */
  private nameWatchedNodes(changes: SearchChanges, now: Set<string>): void {
    for (const id of changes.queries) if (this.keyOf.has(id)) now.add(id)
    for (const id of changes.lists) if (id !== null && this.keyOf.has(id)) now.add(id)
    for (const id of changes.places) for (const node of this.nodesBelow.get(id) ?? []) now.add(node)
    for (const id of changes.blocks) for (const node of this.nodesOnDay.get(id) ?? []) now.add(node)
  }

  /** The rows under the blocks a write moved, or too many of them to list. */
  private rowsMovedBelow(ctx: Ctx, changes: SearchChanges): { movedBelow: string[]; movedTooMany: boolean } {
    let movedBelow: string[] = []
    let movedTooMany = false
    if (changes.places.length > 0 && [...this.kept.values()].some((k) => !k.stale && (k.past?.below.length ?? 0) > 0)) {
      const rows = rowsBelow(ctx, changes.places, this.movedRows)
      if (rows === null) movedTooMany = true
      else movedBelow = rows
    }
    return { movedBelow, movedTooMany }
  }

  /** The kept queries a write changed what they read past their blocks, or that no re-test keeps. */
  private retestPastReads(t: TakeState): void {
    const { ctx, changes, now, later, definitions, tagSettings, fieldsChanged, movedTooMany } = t
    for (const kept of this.kept.values()) {
      if (kept.stale) continue
      if (!kept.retest) {
        this.unindex(kept, true)
        this.name(kept, later)
      } else if (
        (definitions && kept.readsFields) ||
        (tagSettings && kept.readsTags) ||
        (kept.past !== null && pastChanged(ctx, kept.past, changes, fieldsChanged, movedTooMany))
      ) {
        this.unindex(kept, true)
        this.name(kept, now)
      }
    }
  }

  /**
   * A clause on a field reads the node a value names: its text, whether
   * it is in the trash, its links and whether it has a place
   * (`VALUE_TEXT_SQL`, `VALUE_IS_FILLED_SQL`, `VALUE_MENTIONS_SQL`). A
   * query with one on a field whose values name a block the writes changed
   * runs whole once writing pauses, as a query past its blocks does: a
   * node many values name re-tests none of its holders at each word typed
   * in it (EA15b part 2, E22). The fields naming a changed block come back.
   */
  private retestValued(t: TakeState): Set<string> {
    const { ctx, changes, later } = t
    const valued = this.fieldsNaming(ctx, [...new Set([...changes.blocks, ...changes.places])])
    if (valued.size > 0) {
      for (const kept of this.kept.values()) {
        if (kept.stale || !readsAny(kept.valueFields, valued)) continue
        this.unindex(kept, true)
        this.name(kept, later)
      }
    }
    return valued
  }

  /** A run out that read what the writes changed runs again. */
  private markRunsAgain(t: TakeState, valued: ReadonlySet<string>): void {
    const { changes, touched, edited, definitions, tagSettings, fieldsChanged } = t
    for (const running of this.running.values()) {
      if (definitions || tagSettings) running.again = true
      // What it reads past its blocks changed while it ran: a run again.
      const past = running.past
      if (
        past !== null &&
        (changes.places.length > 0 || fieldsChanged || changes.globals.includes('trash') || past.linkedFrom.some((x) => changes.blocks.includes(x)))
      ) {
        running.again = true
      }
      if (running.readsValues && valued.size > 0) running.again = true
      for (const id of [...touched, ...edited]) running.since.add(id)
    }
  }

  /** The kept queries the blocks `ids` could reach: the loose ones, those matching one, those anchored on a node related to one. */
  private keptReaching(ctx: Ctx, ids: readonly string[]): Set<Kept> {
    const reach = new Set<Kept>(this.loose)
    for (const id of ids) for (const kept of this.byMatch.get(id) ?? []) reach.add(kept)
    if (this.byAnchor.size > 0) {
      for (const node of relatedNodes(ctx, ids)) for (const kept of this.byAnchor.get(node) ?? []) reach.add(kept)
    }
    return reach
  }

  /**
   * Each kept query a touched block, or one whose edited time alone moved, could reach is re-tested, and named when
   * its matches or their order changed. The lists holding a touched row are named; one holding a row whose time
   * alone moved only where its node's own view reads the time (#1910).
   */
  private retestReached(t: TakeState): void {
    const { ctx, changes, now, touched, edited, movedBelow } = t
    const ids = [...touched]
    // A move into or out of the Calendar's first levels makes the rows two
    // below it a month or a day, or no longer one: they are tested too.
    const below = belowMoves(ctx, changes)
    for (const id of below.calendar) if (!touched.has(id)) ids.push(id)
    const reaching = edited.length === 0 ? ids : [...ids, ...edited.filter((id) => !ids.includes(id))]
    for (const kept of this.keptReaching(ctx, reaching)) {
      if (kept.stale) continue
      const tested = movedBelow.length > 0 && (kept.past?.below.length ?? 0) > 0 ? [...reaching, ...movedBelow] : reaching
      if (this.retest(ctx, kept, tested)) this.name(kept, now)
    }
    // A list holding a block the writes touched shows its row afresh, its
    // view's order and its counts with it (a block whose references changed
    // counts them); so does one holding a row a move above it took into or
    // out of the outline's reach.
    for (const id of [...ids, ...changes.refs, ...below.reach]) for (const kept of this.byMatch.get(id) ?? []) this.name(kept, now)
    this.nameViewsReadingEdited(ctx, edited, now)
  }

  /** The nodes holding a row whose edited time alone moved, whose own view sorts by the time or shows it (#1910). */
  private nameViewsReadingEdited(ctx: Ctx, edited: readonly string[], now: Set<string>): void {
    const holding = new Set<string>()
    for (const id of edited) for (const kept of this.byMatch.get(id) ?? []) this.name(kept, holding)
    for (const id of now) holding.delete(id)
    if (holding.size === 0) return
    for (const id of statement(ctx.db, VIEWS_READING_EDITED, { pluck: true }).all(JSON.stringify([...holding])) as string[]) now.add(id)
  }

  /**
   * Local midnight: a query that reads the clock (`readsClock`) runs whole
   * at its next ask, though nothing was written, and its nodes are named.
   */
  midnight(): string[] {
    const nodes = new Set<string>()
    for (const kept of this.kept.values()) {
      if (!readsClock(kept.compiled.filter)) continue
      if (!kept.stale) this.unindex(kept, true)
      this.name(kept, nodes)
    }
    return [...nodes]
  }

  /**
   * The fields a kept query reads whose values name one of `ids`, or, with
   * a query reading every field's (or a run out reading any), every field
   * naming one. None when no value names them, as for nearly every block
   * written.
   */
  private fieldsNaming(ctx: Ctx, ids: readonly string[]): Set<string> {
    if (ids.length === 0) return new Set()
    const fields = new Set<string>()
    let any = [...this.running.values()].some((running) => running.readsValues)
    for (const kept of this.kept.values()) {
      if (kept.stale || kept.valueFields === null) continue
      if (kept.valueFields === 'any') any = true
      else for (const f of kept.valueFields) fields.add(f)
    }
    if (fields.size === 0 && !any) return new Set()
    // From the kept count of each node's fields (`value_fields`, migration
    // v47), where `''` stands for a field with no definition: none of the
    // values naming a node read (EA15b part 9, E39).
    return new Set(
      statement(
        ctx.db,
        `SELECT DISTINCT definition FROM value_fields
          WHERE node ${IN} AND (? OR definition ${IN})`,
        { pluck: true },
      ).all(JSON.stringify(ids), any ? 1 : 0, JSON.stringify([...fields])) as string[],
    )
  }

  /** Nothing kept: the index was built again. A run out answers nothing. */
  clear(): void {
    this.generation++
    this.kept.clear()
    this.byAnchor.clear()
    this.loose.clear()
    this.byMatch.clear()
    this.running.clear()
  }

  /** The node asks for the query `key`, or for none it keeps. */
  private register(nodeId: string, key: string | null): void {
    const was = this.keyOf.get(nodeId)
    if (was === key) return
    if (was !== undefined) dropFrom(this.nodesOf, was, nodeId)
    if (key === null) {
      this.keyOf.delete(nodeId)
      this.placeDay(nodeId, null)
      return
    }
    this.keyOf.set(nodeId, key)
    setOf(this.nodesOf, key).add(nodeId)
  }

  /** Where the node sits as it asks: itself and the blocks above it. */
  private placeNode(nodeId: string, above: ReadonlySet<string>): void {
    for (const id of this.aboveOf.get(nodeId) ?? []) if (!above.has(id)) dropFrom(this.nodesBelow, id, nodeId)
    for (const id of above) setOf(this.nodesBelow, id).add(nodeId)
    this.aboveOf.set(nodeId, new Set(above))
  }

  /** The day the node's query read "this day" from at its last ask, or none. */
  private placeDay(nodeId: string, dayId: string | null): void {
    const was = this.dayOfNode.get(nodeId)
    if (was === dayId) return
    if (was !== undefined) dropFrom(this.nodesOnDay, was, nodeId)
    if (dayId === null) {
      this.dayOfNode.delete(nodeId)
      return
    }
    this.dayOfNode.set(nodeId, dayId)
    setOf(this.nodesOnDay, dayId).add(nodeId)
  }

  /** The nodes asking for a kept query, into `into`. */
  private name(kept: Kept, into: Set<string>): void {
    for (const node of this.nodesOf.get(kept.key) ?? []) into.add(node)
  }

  /**
   * The query run whole and kept, off the main process when the search
   * thread runs it; a run already out for it is the one awaited. It reads
   * the index as the run found it, so what the writes changed meanwhile is
   * re-tested once it is back. A query no re-test keeps is kept as the run
   * found it and runs again at its next ask; one whose fields or tags
   * changed whole runs again now. 'nothing' for a query that matches
   * nothing; null when no run could be made (the thread stopped, the index
   * was built again), for the caller's own run.
   */
  private run(ctx: Ctx, key: string, filter: FilterNode, limit: number, window: number): Promise<Kept | 'nothing' | null> {
    const out = this.running.get(key)
    if (out !== undefined) return out.done
    const generation = this.generation
    const running: Running = {
      since: new Set(),
      again: false,
      past: pastReadsOf(filter),
      readsValues: valueReadsOf(filter) !== null,
      texts: meaningTexts(filter),
      done: Promise.resolve(null),
    }
    running.done = (async (): Promise<Kept | 'nothing' | null> => {
      try {
        for (let tries = 0; tries < 3; tries++) {
          // A run on the thread waits for a large write to end (`hold`): what
          // it reads is then what the session's connection holds, and `since`
          // starts from there.
          while (this.runs !== null && this.gate.waiting !== null) await this.gate.waiting
          if (generation !== this.generation) return null
          running.since.clear()
          running.again = false
          // A clause by meaning asks the worker for its pool, which it keeps.
          const compiled = await compileQuery(ctx, structuredClone(filter))
          if (compiled === null) return 'nothing'
          // A query by meaning ranks by score: every match of its pool is
          // read, put in that order, and its window kept.
          const { meaning } = compiled
          const fetch = meaning === null ? window : Math.max(window, MEANING_POOL_LIMIT)
          const matches =
            this.runs === null
              ? matchBlocks(ctx, compiled, new Set(), fetch, { kept: true })
              : await this.runs(compiled.filter, fetch, meaning)
          if (matches === null || generation !== this.generation) return null
          if (running.again) continue
          const order = orderOf(meaning)
          const ordered = meaning === null ? matches : [...matches].sort((a, b) => (order(a, b) ? -1 : order(b, a) ? 1 : 0))
          const kept = this.keep(key, compiled, { limit, window }, ordered.slice(0, window), matches.length >= fetch || ordered.length > window)
          if (running.since.size > 0) {
            if (kept.retest) this.retest(ctx, kept, [...running.since])
            else this.unindex(kept, true)
          }
          return kept
        }
        return null
      } finally {
        if (this.running.get(key) === running) this.running.delete(key)
      }
    })()
    this.running.set(key, running)
    return running.done
  }

  private keep(key: string, compiled: CompiledQuery, size: { limit: number; window: number }, matches: SearchMatch[], full: boolean): Kept {
    const { limit, window } = size
    const old = this.kept.get(key)
    if (old !== undefined) this.unkeep(old)
    const retest = keptByRetest(compiled.filter)
    const kept: Kept = {
      key,
      compiled,
      limit,
      window,
      matches,
      order: orderOf(compiled.meaning),
      texts: meaningTexts(compiled.filter),
      full,
      stale: false,
      anchors: retest ? anchorsOf(compiled.filter) : null,
      retest,
      past: pastReadsOf(compiled.filter),
      readsFields: reads(compiled.filter, 'property'),
      readsTags: reads(compiled.filter, 'tag'),
      valueFields: valueReadsOf(compiled.filter),
      asked: 0,
    }
    this.kept.set(key, kept)
    if (retest) {
      if (kept.anchors === null) this.loose.add(kept)
      else for (const node of kept.anchors) setOf(this.byAnchor, node).add(kept)
    }
    for (const m of matches) setOf(this.byMatch, m.id).add(kept)
    if (this.kept.size > KEPT_QUERIES) this.evict()
    return kept
  }

  /** Out of the indexes that reach it, and stale: its matches stand for the ask that made them. */
  private unindex(kept: Kept, stale: boolean): void {
    if (kept.anchors !== null) for (const node of kept.anchors) dropFrom(this.byAnchor, node, kept)
    this.loose.delete(kept)
    for (const m of kept.matches) dropFrom(this.byMatch, m.id, kept)
    kept.stale = stale
  }

  private unkeep(kept: Kept): void {
    this.unindex(kept, true)
    this.kept.delete(kept.key)
  }

  private evict(): void {
    const byAge = [...this.kept.values()].sort((a, b) => a.asked - b.asked)
    for (const kept of byAge.slice(0, Math.ceil(KEPT_QUERIES / 10))) this.unkeep(kept)
  }

  /**
   * The query over `ids` alone: a block that matches takes its place in the
   * query's order, and one that no longer does leaves. Past the last row of
   * a list with more beyond it, a match waits for the next whole run, since
   * rows not held may come first. Whether the matches changed.
   */
  private retest(ctx: Ctx, kept: Kept, ids: readonly string[]): boolean {
    const now = new Map(retestBlocks(ctx, kept.compiled, ids).map((m) => [m.id, m]))
    const tested = new Set(ids)
    const last = kept.matches[kept.matches.length - 1]
    let left = false
    const matches: SearchMatch[] = []
    for (const m of kept.matches) {
      if (!tested.has(m.id)) matches.push(m)
      else if (!now.has(m.id)) left = true
    }
    for (const m of now.values()) {
      if (kept.full && last !== undefined && kept.order(last, m)) continue
      matches.push(m)
    }
    matches.sort((a, b) => (kept.order(a, b) ? -1 : kept.order(b, a) ? 1 : 0))
    const before = kept.matches
    for (const m of before) dropFrom(this.byMatch, m.id, kept)
    kept.full = kept.full || matches.length > kept.window
    kept.matches = matches.slice(0, kept.window)
    for (const m of kept.matches) setOf(this.byMatch, m.id).add(kept)
    // Rows left a list with more past it, and its margin is half gone: a whole run fills it again.
    if (kept.full && left && kept.matches.length < (kept.window + kept.limit) / 2) this.unindex(kept, true)
    return before.length !== kept.matches.length || before.some((m, i) => m.id !== present(kept.matches[i]).id)
  }
}

function setOf<K, V>(map: Map<K, Set<V>>, key: K): Set<V> {
  let set = map.get(key)
  if (set === undefined) map.set(key, (set = new Set()))
  return set
}

function dropFrom<K, V>(map: Map<K, Set<V>>, key: K, value: V): void {
  const set = map.get(key)
  if (set === undefined) return
  set.delete(value)
  if (set.size === 0) map.delete(key)
}

/**
 * The nodes a block must relate to for the query to take it, or null when
 * any block can: a node a Field clause holds, or a relation names, at the
 * root or in every arm of an Any. A block relates to a node it sits under,
 * holds, links to, or holds as a value or mentions in one (`relatedNodes`).
 */
function anchorsOf(node: FilterNode): Set<string> | null {
  switch (node.kind) {
    case 'all':
      return anchorsOfAll(node.children)
    case 'any':
      return anchorsOfAny(node.children)
    case 'property': {
      const nodes = namedNodes(node)
      return nodes === null || nodes.some(isThisNode) ? null : new Set(nodes)
    }
    case 'relation':
      // A row under X, above Y, linked from X or part of X relates to it by
      // no edge of its own (P5): any block can enter.
      return isThisNode(node.target) || PAST_RELATIONS.has(node.relation) ? null : new Set([node.target])
    default:
      return null
  }
}

/** The first anchors an `all`'s clause holds: any one clause narrows the rest. */
function anchorsOfAll(children: readonly FilterNode[]): Set<string> | null {
  for (const child of children) {
    const anchors = anchorsOf(child)
    if (anchors !== null) return anchors
  }
  return null
}

/** The anchors of an `any`, held only when every arm has some. */
function anchorsOfAny(children: readonly FilterNode[]): Set<string> | null {
  if (children.length === 0) return null
  const out = new Set<string>()
  for (const child of children) {
    const anchors = anchorsOf(child)
    if (anchors === null) return null
    for (const a of anchors) out.add(a)
  }
  return out
}

const PAST_RELATIONS: ReadonlySet<string> = new Set(['descendant-of', 'ancestor-of', 'linked-from', 'part-of', 'made-at'])

/** What `node` reads past the blocks it lists, or null for nothing. */
function pastReadsOf(node: FilterNode): PastReads | null {
  const out: PastReads = { below: [], above: [], linkedFrom: [], partOf: false }
  const walk = (n: FilterNode): void => {
    if (n.kind === 'all' || n.kind === 'any') n.children.forEach(walk)
    else if (n.kind === 'not') walk(n.child)
    else if (n.kind === 'relation') {
      if (n.relation === 'descendant-of') out.below.push(n.target)
      else if (n.relation === 'ancestor-of') out.above.push(n.target)
      else if (n.relation === 'linked-from') out.linkedFrom.push(n.target)
      else if (n.relation === 'part-of' || n.relation === 'made-at') out.partOf = true
    }
  }
  walk(node)
  return out.below.length + out.above.length + out.linkedFrom.length > 0 || out.partOf ? out : null
}

/**
 * Whether a change set changes what `past` reads of the blocks it names,
 * beyond the rows a re-test takes: a move of Y or of a block above it, a
 * write to X's text, any part-of value, more rows moved under a block than
 * a re-test takes.
 */
function pastChanged(ctx: Ctx, past: PastReads, changes: SearchChanges, fieldsChanged: boolean, movedTooMany: boolean): boolean {
  // A part in the Trash ends its branch of the chain, and the parts under it leave.
  if (past.partOf && (fieldsChanged || changes.globals.includes('trash'))) return true
  if (past.linkedFrom.some((x) => changes.blocks.includes(x))) return true
  if (past.below.length > 0 && movedTooMany) return true
  return past.above.length > 0 && changes.places.length > 0 && aboveMoved(ctx, past.above, new Set(changes.places))
}

/** Whether a block `above` names, or one above it, is among the `moved`. */
function aboveMoved(ctx: Ctx, above: readonly string[], moved: ReadonlySet<string>): boolean {
  for (const y of above) {
    if (moved.has(y)) return true
    for (const id of statement(ctx.db, ABOVE_SQL, { pluck: true }).all(y) as string[]) if (moved.has(id)) return true
  }
  return false
}

/**
 * The rows under `ids`, through every placement and the fields a node with
 * no row of its own lives in, as Descendant of walks (backlog #97), or null
 * past `cap` of them.
 */
function rowsBelow(ctx: Ctx, ids: readonly string[], cap: number): string[] | null {
  const rows = statement(
    ctx.db,
    `${walkSql('below', 'SELECT value FROM json_each(?)', true)} SELECT id FROM below LIMIT ?`,
    { pluck: true },
  ).all(JSON.stringify(ids), cap + 1) as string[]
  return rows.length > cap ? null : rows
}

/** Whether a clause of `kind` sits anywhere in the tree. */
function reads(node: FilterNode, kind: 'property' | 'tag'): boolean {
  switch (node.kind) {
    case 'all':
    case 'any':
      return node.children.some((c) => reads(c, kind))
    case 'not':
      return reads(node.child, kind)
    default:
      return node.kind === kind
  }
}

/**
 * The fields whose values a query reads through the nodes they name, by
 * their definitions: a clause on a field reads its value's node (its text,
 * its trash, its links and place), and References a value's own block of
 * any field (its links and place). 'any' for every field; null for none.
 */
type ValueReads = ReadonlySet<string> | 'any' | null

function valueReadsOf(node: FilterNode): ValueReads {
  const out = new Set<string>()
  let any = false as boolean
  const walk = (n: FilterNode): void => {
    if (n.kind === 'all' || n.kind === 'any') n.children.forEach(walk)
    else if (n.kind === 'not') walk(n.child)
    else if (n.kind === 'relation' && n.relation === 'references') any = true
    // A key nothing holds reads no value; once one does, the definitions change and the query runs whole.
    // A bare key reads the fields with no definition, kept as `''` (`fieldsNaming`).
    else if (n.kind === 'property' && n.propertyId !== undefined && n.propertyId !== null) out.add(isBareKeyId(n.propertyId) ? '' : n.propertyId)
  }
  walk(node)
  return any ? 'any' : out.size > 0 ? out : null
}

/** Whether a query's value reads take one of `fields`. */
function readsAny(reads: ValueReads, fields: ReadonlySet<string>): boolean {
  if (reads === null) return false
  if (reads === 'any') return true
  for (const f of reads) if (fields.has(f)) return true
  return false
}

/**
 * The nodes `ids` relate to, by which a query that needs a node is reached:
 * each block itself (a query on its parents, or on what clones it, needs it
 * when it moves, and a moved block is named), its parents, what its text
 * links to, the nodes its values hold, and those a value block of its
 * mentions. Never a list's rows: a block placed in the Library would reach
 * every query needing a node filed there.
 */
function relatedNodes(ctx: Ctx, ids: readonly string[]): Set<string> {
  const list = JSON.stringify(ids)
  const out = new Set<string>(ids)
  for (const sql of [
    `SELECT parent_id FROM placements WHERE block_id ${IN} AND parent_id IS NOT NULL`,
    `SELECT target FROM block_links WHERE source_kind = 'block' AND kind = 'id' AND source_id ${IN}`,
    `SELECT v.ref_block_id FROM block_properties bp CROSS JOIN block_property_values v ON v.property_id = bp.id
      WHERE bp.block_id ${IN} AND v.ref_block_id IS NOT NULL`,
    `SELECT l.target FROM block_properties bp CROSS JOIN block_property_values v ON v.property_id = bp.id
      CROSS JOIN block_links l ON l.source_kind = 'block' AND l.kind = 'id' AND l.source_id = v.ref_block_id
      WHERE bp.block_id ${IN}`,
  ]) {
    for (const id of statement(ctx.db, sql, { pluck: true }).all(list) as string[]) out.add(id)
  }
  return out
}

/**
 * The rows below the blocks that moved: two deep below a move under, or out
 * of, the Calendar's first levels, whose being a month or a day it changed;
 * and every one below a move into or out of the outline's reach. None, for
 * the moves that do neither, nearly all.
 */
function belowMoves(ctx: Ctx, changes: SearchChanges): { calendar: string[]; reach: string[] } {
  const none = { calendar: [], reach: [] }
  if (changes.places.length === 0) return none
  const parents = changes.lists.filter((id): id is string => id !== null)
  const ends = [...changes.places, ...parents]
  const reached = liveAmong(ctx.db, ends)
  const outOfReach = ends.some((id) => !reached.has(id))
  const calendar =
    statement(ctx.db, `SELECT EXISTS (SELECT 1 FROM json_each(?) j WHERE j.value = ? OR ${calendarBlockSql('j.value')})`, {
      pluck: true,
    }).get(JSON.stringify(parents), DAYS_BLOCK_ID) === 1
  if (!outOfReach && !calendar) return none
  const below = (depth: number) =>
    statement(
      ctx.db,
      `WITH RECURSIVE below(id, depth) AS (
         SELECT value, 0 FROM json_each(?)
         UNION SELECT p.block_id, b.depth + 1 FROM placements p JOIN below b ON p.parent_id = b.id WHERE b.depth < ?
       ) SELECT DISTINCT id FROM below`,
      { pluck: true },
    ).all(JSON.stringify(changes.places), depth) as string[]
  return { calendar: calendar ? below(2) : [], reach: outOfReach ? below(1_000_000) : [] }
}
