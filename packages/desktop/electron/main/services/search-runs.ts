// Whole runs of a search node's query, off the main process (EA8,
// docs/plans/ea8-search-kept-current.md, §5; your answer of 2026-10-26: a
// worker thread). The thread (`../search-worker.ts`) holds a read-only
// connection to the workspace's index, which is in WAL mode, and runs a
// query as the main process keeps it (`search-kept.ts`); the kept results
// then re-test what the writes changed while it ran. It also sorts a long
// list in its view's order whole, which the main process then keeps
// (EA10, `list-kept.ts`), and reads a node's holders whole in References'
// order (EA15b part 9, `holders-kept.ts`), and a page's Unlinked mentions
// (EA15b part 10, `unlinked-kept.ts`), and the Calendar's days by year
// (E110, `days-kept.ts`), and a long list's rows for a formula (FX2,
// `formula-kept.ts`), a tag's carriers and a property across a long list's
// rows (FX4), and a long list read from the graph (FX6,
// `formula-graph-lists.ts`), and the Graph's lines whole for its card's
// filter (`graph-lines.ts`). A thread that dies starts again a few times a session; past
// that, a run answers null and the main process runs the query itself.

import type { BlockView, CalendarYear, FilterNode, GraphLineFilter, GraphLinesWhole } from '@aleph/shared'
import { auditSend } from '../audit.js'
import { restartingThread } from '../threads.js'
import type { OrderColumns } from './list-kept.js'
import type { HolderColumns } from './holders-kept.js'
import type { UnlinkedColumns } from './unlinked-kept.js'
import type { ListColumns } from './formula-columns.js'
import type { FieldRead, FieldRequest } from './formula-field-columns.js'
import type { GraphRead } from './formula-graph-lists.js'
import type { TagRead } from './formula-tag-lists.js'
import type { UnlinkedRule } from './unlinked-mentions.js'
import type { MeaningResolution, SearchMatch } from './search.js'

/**
 * What the main process asks of the thread. A run's `meaning` holds the
 * pools of its clauses by meaning, keyed by the clauses of `filter` itself:
 * sent in one message, they stay the same objects there.
 */
export type SearchRunsRequest =
  | { type: 'run'; id: number; filter: FilterNode; limit: number; meaning: MeaningResolution | null }
  /** A list's rows in its view's order: its parent's, the Library's orphans alone when `only` names them. */
  | { type: 'order'; id: number; parentId: string; view: BlockView; only: readonly string[] | null }
  /** A node's holders, as References lists them, read whole and sorted (EA15b part 9). */
  | { type: 'holders'; id: number; nodeId: string }
  /** A page's Unlinked mentions by its rule, read whole in their order (EA15b part 10). */
  | { type: 'unlinked'; id: number; pageId: string; rule: UnlinkedRule }
  /** The Calendar's days, read whole by year (E110). */
  | { type: 'days'; id: number }
  /** A node's rows in their order, with each one's own value, read whole for a formula (FX2, `formula-kept.ts`). */
  | { type: 'formula-rows'; id: number; parentId: string; mark: '.' | ',' }
  /** A tag's carriers with each one's own value, read whole for a formula (FX4, `formula-tag-lists.ts`). */
  | { type: 'formula-tag'; id: number; tagId: string; mark: '.' | ',' }
  /** A list read from the graph by its source's key, whole, for a formula (FX6, `formula-graph-lists.ts`). */
  | { type: 'formula-graph'; id: number; key: string; mark: '.' | ',' }
  /** A stored property across a list's rows, read for a formula (FX4, `formula-field-columns.ts`). */
  | { type: 'formula-field'; id: number; req: FieldRequest }
  /** The Graph's lines: the fields that draw one, and those the filter hides (`graph-lines.ts`). */
  | { type: 'graph-lines'; id: number; filter: GraphLineFilter }
  /** The index was built again, under the same path. */
  | { type: 'reopen' }

/** A run's answer: its matches in the query's order, or a sort's rows, or why there are none. */
export interface SearchRunReply {
  id: number
  matches?: SearchMatch[]
  order?: OrderColumns
  holders?: HolderColumns
  unlinked?: UnlinkedColumns
  days?: CalendarYear[]
  /** A node's rows for a formula: its columns, or null for a node gone. */
  formulaRows?: { columns: ListColumns | null }
  formulaTag?: TagRead
  formulaGraph?: GraphRead
  formulaField?: FieldRead
  graphLines?: GraphLinesWhole
  error?: string
}

export interface SearchRuns {
  /** `filter` run whole as the kept results hold it, its nodes already named; null when the thread can't. */
  run(filter: FilterNode, limit: number, meaning: MeaningResolution | null): Promise<SearchMatch[] | null>
  /** The list's rows sorted whole in `view`'s order; null when the thread can't. */
  order(parentId: string, view: BlockView, only: readonly string[] | null): Promise<OrderColumns | null>
  /** A node's holders read whole and sorted in References' order; null when the thread can't. */
  holders(nodeId: string): Promise<HolderColumns | null>
  /** A page's Unlinked mentions read whole by `rule`, in their order; null when the thread can't. */
  unlinked(pageId: string, rule: UnlinkedRule): Promise<UnlinkedColumns | null>
  /** The Calendar's days read whole, by year, in the Calendar's order; null when the thread can't. */
  days(): Promise<CalendarYear[] | null>
  /** A node's rows read whole with their own values by `mark` (`readListColumns`); null when the thread can't. */
  formulaRows(parentId: string, mark: '.' | ','): Promise<{ columns: ListColumns | null } | null>
  /** A tag's carriers read whole (`readTagColumns`); null when the thread can't. */
  formulaTag(tagId: string, mark: '.' | ','): Promise<TagRead | null>
  /** A list read from the graph whole, by its source's key (`readGraphColumns`); null when the thread can't. */
  formulaGraph(key: string, mark: '.' | ','): Promise<GraphRead | null>
  /** A stored property across a list's rows (`readFieldRows`); null when the thread can't. */
  formulaField(req: FieldRequest): Promise<FieldRead | null>
  /** The Graph's lines read whole (`readLinesWhole`); null when the thread can't. */
  graphLines(filter: GraphLineFilter): Promise<GraphLinesWhole | null>
  /** The index was built again: the thread opens it again. */
  reopened(): void
  stop(): void
}

/** What the main process asks of the thread and waits on: every request but `reopen`. */
type SearchAsk = Exclude<SearchRunsRequest, { type: 'reopen' }>

export function startSearchRuns(options: { workerPath: string; indexPath: string }): SearchRuns {
  const thread = restartingThread<SearchAsk, SearchRunReply>({
    name: 'search',
    workerPath: options.workerPath,
    workerData: { indexPath: options.indexPath },
  })

  /** `make(id)` sent with its audit line, its reply answered; a reply that says it failed is logged. */
  async function ask(make: (id: number) => SearchAsk, channel: string): Promise<SearchRunReply | null> {
    let asked: SearchAsk['type'] = 'run'
    const reply = await thread.ask((id) => {
      const message = make(id)
      asked = message.type
      auditSend(channel, message)
      return message
    })
    if (reply?.error !== undefined) console.error(`[search] a ${asked} failed in the search thread:`, reply.error)
    return reply
  }

  return {
    async run(filter, limit, meaning) {
      return (await ask((id) => ({ type: 'run', id, filter, limit, meaning }), 'search:run'))?.matches ?? null
    },
    async order(parentId, view, only) {
      return (await ask((id) => ({ type: 'order', id, parentId, view, only }), 'search:order'))?.order ?? null
    },
    async holders(nodeId) {
      return (await ask((id) => ({ type: 'holders', id, nodeId }), 'search:holders'))?.holders ?? null
    },
    async unlinked(pageId, rule) {
      return (await ask((id) => ({ type: 'unlinked', id, pageId, rule }), 'search:unlinked'))?.unlinked ?? null
    },
    async days() {
      return (await ask((id) => ({ type: 'days', id }), 'search:days'))?.days ?? null
    },
    async formulaRows(parentId, mark) {
      return (await ask((id) => ({ type: 'formula-rows', id, parentId, mark }), 'search:formula-rows'))?.formulaRows ?? null
    },
    async formulaTag(tagId, mark) {
      return (await ask((id) => ({ type: 'formula-tag', id, tagId, mark }), 'search:formula-tag'))?.formulaTag ?? null
    },
    async formulaGraph(key, mark) {
      return (await ask((id) => ({ type: 'formula-graph', id, key, mark }), 'search:formula-graph'))?.formulaGraph ?? null
    },
    async formulaField(req) {
      return (await ask((id) => ({ type: 'formula-field', id, req }), 'search:formula-field'))?.formulaField ?? null
    },
    async graphLines(filter) {
      return (await ask((id) => ({ type: 'graph-lines', id, filter }), 'search:graph-lines'))?.graphLines ?? null
    },
    reopened() {
      thread.post({ type: 'reopen' } satisfies SearchRunsRequest)
    },
    stop() {
      thread.stop()
    },
  }
}
