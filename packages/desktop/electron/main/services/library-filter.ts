// The Library's filter (docs/plans/library-filter.md): the Library's own
// nodes its view's query matches, kept as a set of their ids.
//
// The filter tests the Library's own nodes alone (D1): the list shows each
// node that matches, and a node opened in place shows all of its rows. A
// walk of everything under the Library would walk most of the workspace,
// and again after every row added anywhere under it.
//
// The set is built whole once, on the search thread where there is one
// (`search-runs.ts`), with the user's query joined to "a child of the
// Library"; the writes made while it ran are re-tested once it is back.
// After that each change set re-tests only the ids it names (D6), so the
// upkeep grows with the size of the write, never with the Library. A node
// you are typing in stays shown until you leave it (D8, `hold`). No node is
// held for being new to the list: the Library takes no rows typed into it
// (spec §6.3), and nodes reach it only by filing.
//
// `list-filter.test.ts` ("the Library's filter") holds the kept set to a
// fresh build after each write of the writer's walk.

import { LIBRARY_BLOCK_ID, formatViewWhere, parseViewWhere, type ChangeSet, type FilterNode, editedIds } from '@aleph/shared'
import type { Ctx, LibraryFilterPort } from './context.js'
import { statement } from '../db/statements.js'
import { countChildRows } from './child-rows.js'
import { compileQuery, matchBlocks, retestBlocks, type CompiledQuery } from './search.js'
import type { WholeRuns } from './search-kept.js'
import { getBlockView } from './views.js'

const CHILD_OF_LIBRARY: FilterNode = { kind: 'relation', relation: 'child-of', target: LIBRARY_BLOCK_ID }

/**
 * The user's filter joined with "a child of the Library". The query stays
 * flat, so a clause by meaning sits where `meaningCut` reads it.
 */
function libraryQuery(filter: FilterNode): FilterNode {
  if (filter.kind === 'all') return { kind: 'all', children: [...filter.children, CHILD_OF_LIBRARY] }
  return { kind: 'all', children: [filter, CHILD_OF_LIBRARY] }
}

/** The Library's filter as kept. */
export interface KeptLibraryFilter {
  /** The `:FILTER_QUERY:` it was built for. */
  readonly query: string
  readonly compiled: CompiledQuery | null
  /** The Library's nodes the query matches. */
  matched: Set<string>
}

/** A whole run out, and the ids the writes named since it began. */
interface Running {
  query: string
  since: Set<string>
  /** Something the query reads changed whole while it ran: it runs again. */
  again: boolean
  done: Promise<KeptLibraryFilter | null>
}

export class LibraryFilter implements LibraryFilterPort {
  private kept: KeptLibraryFilter | null = null
  /** The node held shown while it's typed in. */
  private held: string | null = null
  private running: Running | null = null
  /** One more each time the index is built again, which drops the run out. */
  private generation = 0
  /** Resolved once the large write that holds the thread's runs back has ended; null with none running. */
  private heldRuns: Promise<void> | null = null
  private unheld: (() => void) | null = null

  /**
   * `runs`: where a whole run goes, the search thread; without it, here.
   * `notify` tells the Library's windows when its shown nodes changed with no write.
   */
  constructor(
    private readonly runs: WholeRuns | null,
    private readonly notify: (lists: ReadonlyArray<string | null>) => void,
  ) {}

  /** The filter as kept, or null when the Library has none or it isn't built. */
  get(): KeptLibraryFilter | null {
    return this.kept
  }

  /** Whether the Library shows `block` under its filter: it matches, or it's held. */
  shows(block: string): boolean {
    return this.kept?.matched.has(block) === true || block === this.held
  }

  /** The nodes the Library shows under its filter, the one held among them. */
  shownIds(): string[] {
    const ids = [...(this.kept?.matched ?? [])]
    if (this.held !== null && this.kept?.matched.has(this.held) !== true) ids.push(this.held)
    return ids
  }

  /** The filter, built when it isn't kept or its query changed: null for a Library with none. */
  async ready(ctx: Ctx): Promise<KeptLibraryFilter | null> {
    const query = formatViewWhere(getBlockView(ctx.db, LIBRARY_BLOCK_ID)?.where)
    if (query === null) {
      this.kept = null
      return null
    }
    if (this.kept?.query === query) return this.kept
    if (this.running?.query === query) return this.running.done
    return this.run(ctx, query)
  }

  /**
   * The query run whole and kept, off the main process when the search
   * thread runs it. It reads the index as the run found it, so the ids the
   * writes named meanwhile are re-tested once it is back.
   */
  private run(ctx: Ctx, query: string): Promise<KeptLibraryFilter | null> {
    const generation = this.generation
    const running: Running = { query, since: new Set(), again: false, done: Promise.resolve(null) }
    this.running = running
    running.done = (async (): Promise<KeptLibraryFilter | null> => {
      try {
        for (let tries = 0; tries < 3; tries++) {
          // A run on the thread waits for a large write to end (`holdRuns`):
          // the thread reads committed rows alone.
          while (this.runs !== null && this.heldRuns !== null) await this.heldRuns
          if (generation !== this.generation) return null
          running.since.clear()
          running.again = false
          const filter = parseViewWhere(query)?.filter ?? null
          const compiled = filter === null ? null : await compileQuery(ctx, libraryQuery(structuredClone(filter)))
          let ids: string[] = []
          if (compiled !== null) {
            const limit = countChildRows(ctx, LIBRARY_BLOCK_ID, {}) + 1024
            const found = this.runs === null ? null : await this.runs(compiled.filter, limit, compiled.meaning)
            if (generation !== this.generation) return null
            // No thread, or it failed: here.
            ids = (found ?? matchBlocks(ctx, compiled, new Set(), limit, { kept: true })).map((m) => m.id)
          }
          if (generation !== this.generation) return null
          if (running.again) continue
          // The view changed while it ran: the newer one is built at its next read.
          if (formatViewWhere(getBlockView(ctx.db, LIBRARY_BLOCK_ID)?.where) !== query) return this.kept
          const matched = new Set(ids)
          // The writes made while it ran, which its read may have missed.
          if (compiled !== null && running.since.size > 0) {
            const since = [...running.since]
            for (const id of since) matched.delete(id)
            for (const m of retestBlocks(ctx, compiled, since)) matched.add(m.id)
          }
          this.kept = { query, compiled, matched }
          return this.kept
        }
        return null
      } finally {
        if (this.running === running) this.running = null
      }
    })()
    return running.done
  }

  /**
   * Keep the filter current with a change set: the ids it names re-tested.
   * A change to the query, or to what a clause reads whole (definitions,
   * tags' settings, meaning), lets the filter go, to be built at its next
   * read. `names` adds a list to the change set's `lists`, which every
   * window reads again: the Library, when the nodes it shows or its count
   * changed.
   */
  take(ctx: Ctx, body: Omit<ChangeSet, 'seq' | 'from'>, names: (id: string | null) => void): void {
    if (body.all === true) {
      this.clear()
      return
    }
    if (this.kept === null && this.running === null) return
    const unsure = body.globals.some((g) => g === 'definitions' || g === 'tag-settings' || g === 'meaning')
    const query = formatViewWhere(getBlockView(ctx.db, LIBRARY_BLOCK_ID)?.where)
    const candidates = [
      ...new Set([
        ...body.blocks,
        // An edited time that moved alone: a clause on `edited` tests it again (#1910).
        ...editedIds(body),
        ...body.tags,
        ...body.fields,
        ...body.refs,
        ...body.places,
        // A list's rows changed: its node may now have rows, or none (`shape`).
        ...body.lists.filter((id): id is string => id !== null && id !== LIBRARY_BLOCK_ID),
      ]),
    ]
    const running = this.running
    if (running !== null) {
      for (const id of candidates) running.since.add(id)
      if (unsure || query !== running.query) running.again = true
    }
    const kept = this.kept
    if (kept === null) return
    if (unsure || query !== kept.query) {
      this.kept = null
      names(LIBRARY_BLOCK_ID)
      return
    }
    if (candidates.length === 0) return
    const before = candidates.map((id) => this.shows(id))
    const size = kept.matched.size
    for (const id of candidates) kept.matched.delete(id)
    if (kept.compiled !== null) for (const m of retestBlocks(ctx, kept.compiled, candidates)) kept.matched.add(m.id)
    if (kept.matched.size !== size || candidates.some((id, i) => this.shows(id) !== before[i])) names(LIBRARY_BLOCK_ID)
  }

  /**
   * Hold the Library's node at `placement` shown while it's typed in, or let
   * the held one go (`placement` null, or a row elsewhere): the lists whose
   * shown rows that changes, the Library or none.
   */
  hold(ctx: Ctx, placement: string | null): Array<string | null> {
    const block =
      placement === null
        ? null
        : ((statement(ctx.db, 'SELECT block_id FROM placements WHERE id = ? AND parent_id = ?', { pluck: true }).get(placement, LIBRARY_BLOCK_ID) as
            | string
            | undefined) ?? null)
    if (block === this.held) return []
    const unmatched = (id: string | null) => id !== null && this.kept?.matched.has(id) !== true
    const changed = unmatched(this.held) || unmatched(block)
    this.held = block
    if (!changed || this.kept === null) return []
    this.notify([LIBRARY_BLOCK_ID])
    return [LIBRARY_BLOCK_ID]
  }

  /**
   * A large write of your own runs in slices (EA15b part 3,
   * `write-line.ts`): until it ends, no whole run starts on the search
   * thread, which reads committed rows alone. A run out when the write
   * began stands: its `since` names every slice.
   */
  holdRuns(): void {
    if (this.heldRuns !== null) return
    this.heldRuns = new Promise((resolve) => (this.unheld = resolve))
  }

  unholdRuns(): void {
    const go = this.unheld
    this.heldRuns = null
    this.unheld = null
    go?.()
  }

  /** Nothing kept: the index was built again. A run out answers nothing. */
  clear(): void {
    this.generation++
    this.kept = null
    this.running = null
    this.held = null
  }
}
