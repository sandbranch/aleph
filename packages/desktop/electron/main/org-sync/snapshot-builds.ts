// Where the phone's snapshot is built and written (EA12b,
// docs/plans/ea12-the-folder-of-org-files.md, §3; your answer of 2026-10-29:
// a thread of its own). It was built on the main process from the writer's
// model of the whole workspace, 0.7 s at 100,000 blocks after each pause;
// the writer keeps no such model now. The thread (`../snapshot-worker.ts`)
// reads the index through a connection of its own, builds the snapshot, and
// holds it while the main process runs its search nodes, then writes it with
// their results. The main process holds nothing of it.
//
// A thread that dies is started again a few times a session; past that, the
// snapshot is built on the main process, as it is in the tests.

import type { Database } from 'better-sqlite3'
import type { GraphSnapshot, SnapshotCards, SnapshotFilter, SnapshotFormula, SnapshotInline, SnapshotList } from '@aleph/shared'
import { readOrgFileState } from '../org-file-state.js'
import { restartingThread } from '../threads.js'
import { loadSerializeData } from './serialize-data.js'
import { buildSnapshot, filteredListsOf, snapshotLimit, snapshotStopped, withResults, writeSnapshot, writeSnapshotStopped } from './snapshot.js'
import { formulaNodesOf, withFormulas, withLists } from './snapshot-formulas.js'
import { loadGuesses, saveGuesses } from './snapshot-code.js'
import { inlineNodesOf, withInline } from './snapshot-inline.js'
import { cardListsOf, withCards, type CardList, type CardsWorked } from './snapshot-cards.js'
import { withWeb, type SnapshotWeb } from './snapshot-web.js'
import {
  computedAsks,
  computedFieldsOf,
  withComputed,
  type ComputedAsk,
  type ComputedColumn,
  type ComputedField,
  type ComputedValues,
} from './snapshot-computed.js'

/** A snapshot built: its search nodes, which the main process runs, and the file its index names. */
export interface SnapshotBuilt {
  searchNodes: string[]
  /** Its filtered lists, whose filters the main process runs too (docs/plans/view-filter.md). */
  filteredLists: string[]
  /** Its formula nodes, whose results the main process's keeper answers (FX2, docs/plans/fx2-formula-rows.md 2.10). */
  formulaNodes: string[]
  /** Its nodes whose text holds a formula, whose values the keeper answers too (FX5, docs/plans/fx5-formulas-in-a-sentence.md 2.17). */
  inlineNodes: string[]
  /** Its nodes' properties set by a formula, whose values the main process's keeper works out (FX4 2.16): the nodes by their blocks' rowids, their ids kept with the build. */
  computedFields: ComputedAsk[]
  /** Its lists laid out as Cards, whose cards the main process works out after the searches (backlog #1773). */
  cardLists: CardList[]
  orgSha256: string
  /** Past the limit (EA15b part 13): nothing was built, and the write writes the marker. */
  stopped?: { blocks: number; limit: number }
}

/** What the main process's keeper worked out for a snapshot: its formula nodes' results, the formulas in its sentences, its nodes' properties set by a formula, the first items of its formulas' lists (FX6 D30), and its Cards lists' cards. */
export interface SnapshotWorked {
  formulas: ReadonlyMap<string, SnapshotFormula>
  inline: ReadonlyMap<string, readonly SnapshotInline[]>
  computed: ComputedValues
  lists?: ReadonlyMap<string, SnapshotList>
  cards?: CardsWorked
}

const NOTHING_WORKED: SnapshotWorked = { formulas: new Map(), inline: new Map(), computed: [] }

/** What the main process asks of the thread. */
export type SnapshotRequest =
  | { type: 'build'; id: number }
  | {
      type: 'write'
      id: number
      results: Array<[string, string[]]>
      sha: string
      /** The sites' icons and the cards' pages, as app data keeps them (`snapshot-web.ts`). */
      web: SnapshotWeb
      filters: Array<[string, SnapshotFilter]>
      formulas: Array<[string, SnapshotFormula]>
      inline: Array<[string, readonly SnapshotInline[]]>
      /** A column a property, a text a node: no object a node (FX4 step 11). */
      computed: ComputedColumn[]
      /** A formula's list: 200 ids or texts at most (FX6 D30). */
      lists: Array<[string, SnapshotList]>
      /** Each Cards list's cards, by its node (backlog #1773). */
      cards: Array<[string, SnapshotCards]>
    }
  /** The index was built again, under the same path. */
  | { type: 'reopen' }

export interface SnapshotReply {
  id: number
  built?: SnapshotBuilt | null
  written?: boolean
  error?: string
}

export interface SnapshotBuilds {
  /** Build the snapshot from the index as the last save left it; null with no record, or a write since. */
  build(): Promise<SnapshotBuilt | null>
  /** Write the snapshot last built, its search nodes holding `results`, its lists `filters` and what the keeper `worked` out, run on the file `sha`, with what it carries of the `web`. */
  write(
    results: ReadonlyMap<string, readonly string[]>,
    sha: string,
    web: Readonly<SnapshotWeb>,
    filters?: ReadonlyMap<string, SnapshotFilter>,
    worked?: SnapshotWorked,
  ): Promise<void>
  /** The index was built again. */
  reopened(): void
  stop(): void
}

/** The snapshot built from one read of an index, held until it is written. */
export class SnapshotBuilder {
  private built: GraphSnapshot | null = null
  /** The filtered lists of the snapshot built last: a filter run for another list is left out. */
  private filtered = new Set<string>()
  /** The last build passed the limit: its write writes the marker. */
  private stopped: { blocks: number; limit: number } | null = null
  /** The properties set by a formula of the snapshot built last, with its nodes that have them. */
  private computed: ComputedField[] = []

  constructor(
    private readonly folder: string,
    private readonly limit: number = snapshotLimit(),
    /** The app's data folder, which keeps the code guesses between launches. */
    appDataDir: string | null = null,
  ) {
    loadGuesses(appDataDir)
  }

  /**
   * The snapshot of what `db` holds, in one read: null when the index has
   * no record of the files, or holds a write the files don't, which the
   * next save's snapshot takes. Past the limit (EA15b part 13, E86) nothing
   * is built: the blocks are counted first.
   */
  build(db: Database): SnapshotBuilt | null {
    let filteredLists: string[] = []
    let computedFields: ComputedField[] = []
    let stopped: { blocks: number; limit: number } | null = null
    let sha = ''
    this.built = db.transaction(() => {
      const record = readOrgFileState(db)
      if (record?.dirty !== false) return null
      stopped = snapshotStopped(db, this.limit)
      if (stopped !== null) {
        sha = record.sha256
        return null
      }
      const built = buildSnapshot({ db, requestOrgSync: () => {} }, loadSerializeData(db))
      if (built !== null) {
        filteredLists = filteredListsOf(db, built)
        computedFields = computedFieldsOf(db, built)
      }
      return built
    })()
    // The guesses this build made, to the file once; the write goes on while the snapshot does.
    void saveGuesses()
    this.filtered = new Set(filteredLists)
    this.computed = computedFields
    this.stopped = stopped
    if (stopped !== null)
      return { searchNodes: [], filteredLists: [], formulaNodes: [], inlineNodes: [], computedFields: [], cardLists: [], orgSha256: sha, stopped }
    if (this.built === null) return null
    return {
      searchNodes: Object.entries(this.built.nodes).flatMap(([id, node]) => (node.kind === 'search' ? [id] : [])),
      filteredLists,
      formulaNodes: formulaNodesOf(this.built),
      inlineNodes: inlineNodesOf(this.built),
      computedFields: computedAsks(computedFields),
      cardLists: cardListsOf(this.built),
      orgSha256: this.built.orgSha256,
    }
  }

  /** The snapshot built last, written with `results`, what the keeper worked out, its Cards lists' cards, the sites' icons and the cards' pages; nothing without one. */
  write(
    results: ReadonlyMap<string, readonly string[]>,
    sha: string,
    web: Readonly<SnapshotWeb> = {},
    filters: ReadonlyMap<string, SnapshotFilter> = new Map(),
    worked: SnapshotWorked = NOTHING_WORKED,
  ): void {
    if (this.stopped !== null) {
      writeSnapshotStopped(this.folder, this.stopped)
      this.stopped = null
      return
    }
    const snapshot = this.built
    this.built = null
    if (snapshot === null) return
    const listed = withResults(snapshot, results, sha, filters, this.filtered)
    const formulas = withLists(withFormulas(listed, worked.formulas), worked.lists ?? new Map())
    const written = withComputed(withInline(formulas, worked.inline), this.computed, worked.computed)
    writeSnapshot(this.folder, withWeb(withCards(written, worked.cards ?? new Map()), web))
  }
}

/** The snapshot built on the main process: the tests', and a session's past its thread's restarts. */
export function snapshotsHere(folder: string, db: () => Database | null, appDataDir: string | null = null): SnapshotBuilds {
  const builder = new SnapshotBuilder(folder, undefined, appDataDir)
  return {
    build: async () => {
      const open = db()
      return open === null ? null : builder.build(open)
    },
    write: async (results, sha, web, filters, worked) => {
      builder.write(results, sha, web, filters, worked)
    },
    reopened: () => {},
    stop: () => {},
  }
}

export function startSnapshotThread(options: {
  workerPath: string
  indexPath: string
  folder: string
  db: () => Database | null
  appDataDir?: string
}): SnapshotBuilds {
  const thread = restartingThread<Exclude<SnapshotRequest, { type: 'reopen' }>, SnapshotReply>({
    name: 'snapshot',
    workerPath: options.workerPath,
    workerData: { indexPath: options.indexPath, folder: options.folder, appDataDir: options.appDataDir ?? null },
  })
  const here = snapshotsHere(options.folder, options.db, options.appDataDir ?? null)
  let stopped = false
  /** Built here, past the restarts: the write goes here too. */
  let builtHere = false

  return {
    async build() {
      builtHere = !thread.start()
      if (builtHere) return stopped ? null : here.build()
      const reply = await thread.ask((id) => ({ type: 'build', id }))
      if (reply === null) return null
      if (reply.error !== undefined) throw new Error(reply.error)
      return reply.built ?? null
    },
    async write(results, sha, web, filters = new Map(), worked = NOTHING_WORKED) {
      if (builtHere) return here.write(results, sha, web, filters, worked)
      const reply = await thread.ask((id) => ({
        type: 'write',
        id,
        results: [...results].map(([nodeId, ids]) => [nodeId, [...ids]]),
        sha,
        web: { ...web },
        filters: [...filters],
        formulas: [...worked.formulas],
        inline: [...worked.inline],
        computed: [...worked.computed],
        lists: [...(worked.lists ?? [])],
        cards: [...(worked.cards ?? [])],
      }))
      if (reply?.error !== undefined) throw new Error(reply.error)
    },
    reopened() {
      thread.post({ type: 'reopen' } satisfies SnapshotRequest)
    },
    stop() {
      stopped = true
      thread.stop()
    },
  }
}
