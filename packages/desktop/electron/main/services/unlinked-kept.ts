// A page's Unlinked mentions, kept in their order as the writes come
// (EA15b part 10, E88, docs/plans/ea15-the-budgets.md).
//
// A page's Unlinked mentions are every row whose text says one of the
// page's names, with no link to it, newest edit first: a full-text search
// no index orders. Read whole at each ask, the catalogue's page at 500k
// blocks (32,562 mentions) cost 140 ms on the main process, at its open, at
// each window of the list, and at every pause in the writes while the page
// was open. A page whose names the index matches in more than 500 rows
// (`LIST_FIRST_WINDOW`) is read once on the search thread
// (`search-runs.ts`), light, then kept here. Each change set moves the rows
// it names in `blocks` and `places`: their entries leave, and they are read
// again by the list's own query, the index asked of each by its row
// (`readUnlinked`), and placed by a binary search. A row's text, kind,
// places, last edit and trash are all a row's own, so a write that changes
// one names the row. A change to the definitions, a change past 2,000 ids,
// or the page's names changed lets its list go, and its next ask reads it
// again.
//
// `unlinked-kept.test.ts` holds each kept list to a whole read after every
// write of the writer's walk, with its read answered at once and late.

import { LIST_FIRST_WINDOW, type ChangeSet, editedIds, present } from '@aleph/shared'
import type { Ctx, UnlinkedPort } from './context.js'
import { KeptEntries, type KeptBuild, type KeptList } from './kept-entries.js'
import { denser } from './newest-walk.js'
import { compareUnlinked, readUnlinked, unlinkedRule, type UnlinkedEntry, type UnlinkedRule } from './unlinked-mentions.js'

/** What a change set names that a kept list of unlinked mentions reads. */
export type UnlinkedChanges = Pick<ChangeSet, 'blocks' | 'edited' | 'places' | 'globals' | 'all'>

/** A page's unlinked mentions in their order, as columns: what the search thread answers, sent between threads. */
export interface UnlinkedColumns {
  places: string[]
  blocks: string[]
  at: number[]
}

/** A page's unlinked mentions read whole by `rule`, as columns: what the search thread runs. */
export function unlinkedColumns(ctx: Ctx, pageId: string, rule: UnlinkedRule): UnlinkedColumns {
  const entries = readUnlinked(ctx, pageId, rule)
  return { places: entries.map((e) => e.place), blocks: entries.map((e) => e.block), at: entries.map((e) => e.at) }
}

function entriesOfColumns(columns: UnlinkedColumns): UnlinkedEntry[] {
  return columns.places.map((place, i) => ({ place, block: present(columns.blocks[i]), at: present(columns.at[i]) }))
}

interface Kept extends KeptList<UnlinkedEntry> {
  /** The rule the list was read by: the page's names then. */
  rule: UnlinkedRule
  /** The entries' places, made at the first ask after a move. */
  places: string[] | null
}

/** A read out, by the rule it reads with. */
interface Build extends KeptBuild {
  rule: UnlinkedRule
}

export class UnlinkedKeeper extends KeptEntries<'block', UnlinkedEntry, UnlinkedColumns, Kept, Build> implements UnlinkedPort {
  private readonly from: number

  /**
   * `build`: where a whole read goes, the search thread; without it, here.
   * `from`: the rows the index matches past which a page's list is kept; a
   * lighter page is read whole at each read (a test keeps every page).
   */
  constructor({ build = null, from = LIST_FIRST_WINDOW }: { build?: ((pageId: string, rule: UnlinkedRule) => Promise<UnlinkedColumns | null>) | null; from?: number } = {}) {
    super('block', compareUnlinked, build === null ? null : (pageId, out) => build(pageId, out.rule))
    this.from = from
  }

  /** The places of the page's kept unlinked mentions, in their order; null when none are kept. */
  placesOf(pageId: string): readonly string[] | null {
    const kept = this.asked(pageId)
    if (kept === undefined) return null
    kept.places ??= kept.entries.map((e) => e.place)
    return kept.places
  }

  /** What a change set's writes changed: each kept page's rows it named moved, or the page's list let go. */
  take(ctx: Ctx, changes: UnlinkedChanges): void {
    if (this.nothingToMove(changes)) return
    // A row that becomes a field's definition leaves every list, named by
    // no write of its own.
    if (changes.globals.includes('definitions')) {
      this.dropAll()
      return
    }
    // An edited time that moved alone may reorder the mentions, newest edit first (#1910).
    const touched = new Set<string>([...changes.blocks, ...editedIds(changes), ...changes.places])
    if (touched.size === 0) return
    // The page named: its names may have changed, and with them its rule.
    const renamed = (pageId: string, list: Kept | Build): boolean => {
      if (!touched.has(pageId)) return false
      return unlinkedRule(ctx, pageId)?.query !== list.rule.query
    }
    this.moveAll(ctx, touched, renamed)
  }

  /** A page whose names the index matches in enough rows, and that lists any: its list is kept. */
  protected heavy(ctx: Ctx, pageId: string): Build | null {
    const rule = unlinkedRule(ctx, pageId)
    if (rule === null) return null
    if (this.from > 0 && !denser(ctx.db, rule.query, this.from)) return null
    return { rule, since: new Set(), again: false, done: Promise.resolve(false) }
  }

  /** The page's names read again, for a read that runs again: none, and it lists nothing. */
  protected restart(ctx: Ctx, pageId: string, build: Build): boolean {
    const rule = unlinkedRule(ctx, pageId)
    if (rule === null) return false
    build.rule = rule
    return true
  }

  protected readHere(ctx: Ctx, pageId: string, build: Build): UnlinkedEntry[] {
    return readUnlinked(ctx, pageId, build.rule)
  }

  protected entriesOf(columns: UnlinkedColumns): UnlinkedEntry[] {
    return entriesOfColumns(columns)
  }

  protected made(build: Build, entries: UnlinkedEntry[], asked: number): Kept {
    return { rule: build.rule, entries, per: new Map(), places: null, asked }
  }

  /** The page's entries of the blocks among `ids`, by the list's own query. */
  protected among(ctx: Ctx, pageId: string, kept: Kept, ids: string[]): UnlinkedEntry[] {
    return readUnlinked(ctx, pageId, kept.rule, ids)
  }

  protected moved(kept: Kept): void {
    kept.places = null
  }
}

/** The pages' unlinked mentions kept, those the index matches in enough rows, before a read of them: nothing without a keeper. */
export async function unlinkedReady(ctx: Ctx, pageIds: readonly string[]): Promise<void> {
  const unlinked = ctx.unlinked
  if (unlinked === undefined) return
  for (const id of new Set(pageIds)) await unlinked.ready(ctx, id)
}
