// The thread that runs a search node's query whole, off the main process
// (EA8, docs/plans/ea8-search-kept-current.md, §5): `services/search-runs.ts`
// starts it, one per open workspace. It reads the workspace's index through
// a read-only connection of its own, and answers each run with the blocks
// the query matches, in its order, as the main process keeps them
// (`services/search-kept.ts`). It also sorts a long list in its view's
// order whole, as the main process keeps it (EA10, `services/list-kept.ts`),
// reads a node's holders whole in References' order (EA15b part 9,
// `services/holders-kept.ts`), and a page's Unlinked mentions (EA15b part
// 10, `services/unlinked-kept.ts`), and the Calendar's days by year (E110,
// `services/days-kept.ts`), and a long list's rows for a formula (FX2,
// `services/formula-kept.ts`), a tag's carriers and a property across a long
// list's rows (FX4), and a long list read from the graph (FX6,
// `services/formula-graph-lists.ts`), and the Graph's lines whole
// (`services/graph-lines.ts`).

// The app's clock, set before any module below reads the time (./clock-start.ts).
import './clock-start.js'
import { parentPort, workerData } from 'node:worker_threads'
import Database from 'better-sqlite3'
import type { BlockView, FilterNode } from '@aleph/shared'
import { registerQueryFunctions } from './db/query-functions.js'
import { sortWhole } from './services/list-kept.js'
import { holderColumns } from './services/holders-kept.js'
import { readCalendarYears } from './services/calendar-blocks.js'
import { readListColumns } from './services/formula-world.js'
import { readFieldRows } from './services/formula-field-columns.js'
import { readGraphColumns } from './services/formula-graph-lists.js'
import { readLinesWhole } from './services/graph-lines.js'
import { readTagColumns } from './services/formula-tag-lists.js'
import { unlinkedColumns } from './services/unlinked-kept.js'
import type { UnlinkedRule } from './services/unlinked-mentions.js'
import { compileQuery, matchBlocks, type MeaningResolution } from './services/search.js'
import type { SearchRunReply, SearchRunsRequest } from './services/search-runs.js'
import { present } from '@aleph/shared'

const { indexPath } = workerData as { indexPath: string }
const open = () => {
  const db = new Database(indexPath, { readonly: true, fileMustExist: true })
  registerQueryFunctions(db)
  return db
}
let db = open()
const port = present(parentPort)

port.on('message', (message: SearchRunsRequest) => {
  switch (message.type) {
    case 'run':
      void run(message.id, message.filter, message.limit, message.meaning)
      break
    case 'order':
      order(message.id, message.parentId, message.view, message.only)
      break
    case 'holders':
      holders(message.id, message.nodeId)
      break
    case 'unlinked':
      unlinked(message.id, message.pageId, message.rule)
      break
    case 'days':
      answer(message.id, () => ({ days: readCalendarYears(db) }))
      break
    case 'formula-rows':
      answer(message.id, () => ({ formulaRows: { columns: readListColumns(db, message.parentId, message.mark) } }))
      break
    case 'formula-tag':
      answer(message.id, () => ({ formulaTag: readTagColumns(db, message.tagId, message.mark) }))
      break
    case 'formula-graph':
      answer(message.id, () => ({ formulaGraph: readGraphColumns(db, message.key, message.mark) }))
      break
    case 'formula-field':
      answer(message.id, () => ({ formulaField: readFieldRows(db, message.req) }))
      break
    case 'graph-lines':
      answer(message.id, () => ({ graphLines: readLinesWhole(db, message.filter) }))
      break
    case 'reopen':
      db.close()
      db = open()
      break
  }
})

async function run(id: number, filter: FilterNode, limit: number, meaning: MeaningResolution | null): Promise<void> {
  const reply = (answer: SearchRunReply) => {
    port.postMessage(answer)
  }
  try {
    // The thread has no semantic index: a clause by meaning comes with its pool.
    const ctx = { db, requestOrgSync: () => {} }
    const compiled = await compileQuery(ctx, filter, { meaning })
    reply({ id, matches: compiled === null ? [] : matchBlocks(ctx, compiled, new Set(), limit, { kept: true }) })
  } catch (err) {
    // why: the error goes back to the asker in the reply.
    reply({ id, error: err instanceof Error ? err.message : String(err) })
  }
}

function order(id: number, parentId: string, view: BlockView, only: readonly string[] | null): void {
  try {
    port.postMessage({ id, order: sortWhole({ db, requestOrgSync: () => {} }, parentId, view, only) } satisfies SearchRunReply)
  } catch (err) {
    // why: the error goes back to the asker in the reply.
    port.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies SearchRunReply)
  }
}

function holders(id: number, nodeId: string): void {
  try {
    port.postMessage({ id, holders: holderColumns({ db, requestOrgSync: () => {} }, nodeId) } satisfies SearchRunReply)
  } catch (err) {
    // why: the error goes back to the asker in the reply.
    port.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies SearchRunReply)
  }
}

function unlinked(id: number, pageId: string, rule: UnlinkedRule): void {
  try {
    port.postMessage({ id, unlinked: unlinkedColumns({ db, requestOrgSync: () => {} }, pageId, rule) } satisfies SearchRunReply)
  } catch (err) {
    // why: the error goes back to the asker in the reply.
    port.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies SearchRunReply)
  }
}

/** Posts what `read` reads, or why it couldn't. */
function answer(id: number, read: () => Omit<SearchRunReply, 'id'>): void {
  try {
    port.postMessage({ id, ...read() } satisfies SearchRunReply)
  } catch (err) {
    // why: the main process reads the days itself when the thread answers an error.
    port.postMessage({ id, error: err instanceof Error ? err.message : String(err) } satisfies SearchRunReply)
  }
}
