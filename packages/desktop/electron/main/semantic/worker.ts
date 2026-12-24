// The semantic index's worker (docs/plans/s2-semantic-index.md): an Electron
// utility process, one per open workspace. It reads the workspace's index
// read-only, keeps every block's vector in `vectors.db`, runs a pass over
// what the main process says changed (EA9,
// docs/plans/ea9-semantic-index-by-change.md), a whole pass only when it
// has nothing to go on, and answers searches over what it holds.

// The app's clock, set before any module below reads the time (./clock-start.ts).
import '../clock-start.js'
import { backgroundBand, IS_MAC } from '../platform.js'
import Database from 'better-sqlite3'
import { APP_MODEL, createOnnxEmbedder, type Embedder } from '@aleph/embeddings'
import { RELATED_CONFIG, type SemanticHit, type SemanticStatus, present, now as clockNow } from '@aleph/shared'
import type { Ctx } from '../services/context.js'
import { DOCUMENTS_VERSION } from '../services/semantic-documents.js'
import { KeptAnswers } from './answers.js'
import { runChanges, runWhole, wholeOwed } from './indexer.js'
import { rankOf, scorePairs } from './related-vector.js'
import { VectorIndex, nearest, openVectorStore, type WholePass } from './vector-store.js'
import type { WorkerRequest, WorkerReply } from './worker-protocol.js'

/** Past this long with nothing to embed or search, the model is let go. */
const IDLE_MS = 10 * 60 * 1000
/** A pasted wall of text in one row reads its first 2,048 tokens. */
const MAX_TOKENS = 2048
/**
 * Tokens a batch embeds, padding included: as fast as 8,192 and half the
 * memory, and a query waits behind one small batch (EA9, 2026-10-26).
 */
const BATCH_TOKENS = 1024

const port = process.parentPort
const reply = (message: WorkerReply) => {
  port.postMessage(message)
}

let ctx: Ctx | null = null
let indexPath: string | null = null
/** Connections to an index a reload replaced, closed once the pass reading one ends. */
const retired: Array<Ctx['db']> = []
let store: ReturnType<typeof openVectorStore> | null = null
const index = new VectorIndex(APP_MODEL.dimensions)
let modelDir = ''
let threads = 1
let model: Promise<Embedder> | null = null
let idle: NodeJS.Timeout | null = null
let running = false
/** A pass was asked for while one ran. */
let again = false
/** The whole pass owed, and a count each ask for one from the first block bumps. */
let whole: WholePass | null = null
let wholeAsked = 0
/** How far a whole pass has got, of how many blocks, and when it read each slice in the last minute. */
let progress: { done: number; total: number; samples: Array<[ms: number, done: number]> } | null = null
let error: string | null = null
/** What Related and the clauses by meaning were last answered, which a pass's end tests (§4). */
const answers = new KeptAnswers()

/** The rate a whole pass's time left is read at: its last minute. */
const RATE_MS = 60_000

/** The model, loaded on first need and let go after IDLE_MS of quiet. */
async function embedder(): Promise<Embedder> {
  if (idle !== null) clearTimeout(idle)
  idle = setTimeout(() => {
    const m = model
    model = null
    idle = null
    void m?.then((e) => e.dispose())
  }, IDLE_MS)
  model ??= createOnnxEmbedder(APP_MODEL, modelDir, { threads, maxTokens: MAX_TOKENS, batchTokens: BATCH_TOKENS })
  return model
}

/**
 * macOS's background band, where Spotlight indexes (your answer of
 * 2026-10-26): the worker works on the efficiency cores with its disk
 * throttled, and leaves it while the Mac is on power and has had no input
 * for two minutes (the main process says when), or while a search waits on
 * it.
 */
const band = (() => {
  let lifted = false
  let searches = 0
  let applied: boolean | null = null
  let queue = Promise.resolve()
  const apply = () => {
    const inside = !lifted && searches === 0
    if (inside === applied || !IS_MAC) return
    applied = inside
    queue = queue.then(
      () =>
        new Promise<void>((resolve) => {
          backgroundBand(process.pid, inside, (error) => {
            if (error !== null) console.error('[semantic] the background band could not be set:', error)
            resolve()
          })
        }),
    )
  }
  return {
    enter: apply,
    lift(next: boolean) {
      lifted = next
      apply()
    },
    async serving<T>(work: () => Promise<T>): Promise<T> {
      searches++
      apply()
      try {
        return await work()
      } finally {
        searches--
        apply()
      }
    },
  }
})()

/** The blocks `ids` sit under within Related's depth, by any place: a page's rows it gained. */
function pagesAbove(db: Ctx['db'], ids: readonly string[]): Set<string> {
  if (ids.length === 0) return new Set()
  return new Set(
    db
      .prepare(
        `WITH RECURSIVE up(id, depth) AS (
           SELECT value, 0 FROM json_each(?)
           UNION SELECT p.parent_id, up.depth + 1 FROM placements p JOIN up ON p.block_id = up.id
            WHERE up.depth < ? AND p.parent_id IS NOT NULL
         ) SELECT DISTINCT id FROM up WHERE depth > 0`,
      )
      .pluck()
      .all(JSON.stringify(ids), RELATED_CONFIG.subtreeMaxDepth) as string[],
  )
}

/**
 * A pass, or a slice of a whole one, ended: the answers its vectors could
 * have changed go to the main process, which names them to the windows with
 * the index's status. `everything`: a whole pass ended, and every answer
 * says whether it still indexes.
 */
function passed(on: Ctx, changed: ReadonlySet<string>, everything = false): void {
  const named = everything
    ? answers.all()
    : answers.empty
      ? { related: [], queries: [] }
      : answers.named(changed, (id) => index.get(id), pagesAbove(on.db, [...changed]))
  reply({ type: 'passed', ...named })
}

/** Owe a whole pass from the first block: the index was built again. */
function owe(pass: WholePass): void {
  whole = pass
  wholeAsked++
  store?.setWhole(pass)
}

/**
 * One pass at a time; a sync while one runs asks for another after it. A
 * whole pass owed goes first, and takes what was sent before it began, which
 * the index it reads holds; then what is kept, by change.
 */
async function pass(): Promise<void> {
  if (ctx === null || store === null) return
  if (running) {
    again = true
    return
  }
  running = true
  const kept = store
  try {
    const embed = async (texts: string[]) => (await embedder()).embed(texts, 'document')
    const on = ctx
    if (whole !== null) {
      const asked = wholeAsked
      const { kind } = whole
      const { upTo } = kept.pending()
      reply({ type: 'whole', running: true })
      try {
        await runWhole(on, kept, index, embed, {
          from: whole.from,
          onSlice: (to, done, total, changed) => {
            // Asked again from the first block meanwhile: that pass follows.
            if (asked !== wholeAsked) return
            whole = { kind, from: to }
            kept.setWhole(whole)
            const now = clockNow()
            const samples = [...(progress?.samples ?? []).filter(([ms]) => now - ms <= RATE_MS), [now, done] as [number, number]]
            progress = { done, total, samples }
            if (changed.size > 0) passed(on, changed)
          },
        })
      } finally {
        reply({ type: 'whole', running: false })
      }
      if (asked === wholeAsked) {
        whole = null
        progress = null
        kept.setWhole(null)
        kept.donePending(upTo)
        passed(on, new Set(), true)
      } else {
        again = true
      }
    }
    const { upTo, changes } = kept.pending()
    if (upTo > 0) {
      const start = performance.now()
      const cpu = process.cpuUsage()
      const result = await runChanges(on, kept, index, embed, changes)
      kept.donePending(upTo)
      if (result.changed.size > 0) passed(on, result.changed)
      const used = process.cpuUsage(cpu)
      console.log(
        `[semantic] a pass read ${result.read} documents, embedded ${result.embedded} and took out ${result.removed}` +
          ` in ${Math.round(performance.now() - start)} ms (${Math.round((used.user + used.system) / 1000)} ms of CPU)`,
      )
    }
    error = null
  } catch (err) {
    error = err instanceof Error ? err.message : String(err)
    console.error('[semantic] a pass failed:', err)
  } finally {
    running = false
    for (const db of retired.splice(0)) db.close()
    if (again) {
      again = false
      void pass()
    }
  }
}

/** A whole pass's seconds left at the last minute's rate; null until it has two slices in it. */
function secondsLeft(p: NonNullable<typeof progress>): number | null {
  const first = p.samples[0]
  const last = p.samples.at(-1)
  if (first === undefined || last === undefined || last[0] === first[0] || last[1] === first[1]) return null
  const perMs = (last[1] - first[1]) / (last[0] - first[0])
  return Math.round((p.total - p.done) / perMs / 1000)
}

function status(): SemanticStatus {
  if (progress === null || whole === null) {
    return { model: APP_MODEL.id, indexed: index.size, total: index.size, indexing: running || whole !== null, error }
  }
  return {
    model: APP_MODEL.id,
    indexed: progress.done,
    total: progress.total,
    indexing: true,
    error,
    pass: { kind: whole.kind, done: progress.done, of: progress.total, secondsLeft: secondsLeft(progress) },
  }
}

/**
 * The blocks nearest `query`. A search node's clause (`pool`) is answered as
 * kept while no pass has named it, and searched again with its kept vector
 * once one has: its text asks the model once.
 */
async function search(query: string, limit: number, within?: string[], pool = false): Promise<SemanticHit[]> {
  if (store === null || query.trim() === '') return []
  const kept = pool && within === undefined ? answers.pool(query, limit) : null
  if (kept?.hits) return [...kept.hits]
  if (index.size === 0) {
    if (pool && within === undefined) answers.keepPool(query, null, [], limit)
    return []
  }
  const on = store
  const vector = kept?.vector ?? present((await band.serving(async () => (await embedder()).embed([query], 'query')))[0])
  const hits = nearest(index, on, vector, limit, within === undefined ? undefined : new Set(within))
  if (pool && within === undefined) answers.keepPool(query, vector, hits, limit)
  return hits
}

/** The blocks nearest a page by its rank vector; none while it has no vector of its own. */
function related(blockId: string, levels: string[][], decay: number, limit: number): SemanticHit[] {
  const rank = rankOf((id) => index.get(id), { blockId, levels }, decay)
  if (store === null) return []
  // No vector of its own yet: kept all the same, so the pass that makes one names the page.
  if (rank === undefined) {
    answers.keepRelated(blockId, null, levels, [], limit)
    return []
  }
  const hits = nearest(index, store, rank, limit)
  answers.keepRelated(blockId, rank, levels, hits, limit)
  return hits
}

port.on('message', (event) => {
  const message = event.data as WorkerRequest
  switch (message.type) {
    case 'start': {
      modelDir = message.modelDir
      threads = message.threads
      indexPath = message.indexPath
      band.enter()
      const db = new Database(message.indexPath, { readonly: true, fileMustExist: true })
      ctx = { db, requestOrgSync: () => {} }
      const opened = openVectorStore(message.vectorsPath, APP_MODEL)
      store = opened
      whole = wholeOwed({
        fresh: opened.fresh,
        left: opened.whole(),
        documentsChanged: opened.documents() !== DOCUMENTS_VERSION,
        rebuilt: message.rebuilt,
        crashed: opened.crashed(),
      })
      opened.setWhole(whole)
      opened.setDocuments(DOCUMENTS_VERSION)
      opened.begin()
      opened.loadInto(index)
      // The status a window shows waited for this.
      passed(ctx, new Set())
      void pass()
      return
    }
    case 'sync':
      // Kept before anything is read, so a quit or a crash loses none of it.
      store?.addPending(message.changes)
      void pass()
      return
    case 'band':
      band.lift(message.lifted)
      return
    case 'reopen':
      // The old file was replaced by a rebuild: this connection still reads
      // it. A pass running on it finishes there, and the next reads the new.
      if (ctx !== null && indexPath !== null) {
        retired.push(ctx.db)
        ctx = { db: new Database(indexPath, { readonly: true, fileMustExist: true }), requestOrgSync: () => {} }
        if (!running) for (const db of retired.splice(0)) db.close()
      }
      // Built whole from the file: what changed is unnamed until EA11 reloads by heading.
      owe({ kind: whole?.kind ?? 'check', from: 0 })
      void pass()
      return
    case 'search':
      search(message.query, message.limit, message.within, message.kept === true).then(
        (hits) => {
          reply({ type: 'search', id: message.id, hits })
        },
        (err: unknown) => {
          reply({ type: 'error', id: message.id, message: String(err) })
        },
      )
      return
    case 'related':
      try {
        reply({ type: 'search', id: message.id, hits: related(message.blockId, message.levels, message.decay, message.limit) })
      } catch (err) {
        // why: the error goes back to the asker in the reply.
        reply({ type: 'error', id: message.id, message: String(err) })
      }
      return
    case 'similarity':
      try {
        reply({ type: 'similarity', id: message.id, scores: scorePairs((id) => index.get(id), message.rows, message.cols, message.decay) })
      } catch (err) {
        // why: the error goes back to the asker in the reply.
        reply({ type: 'error', id: message.id, message: String(err) })
      }
      return
    case 'status':
      reply({ type: 'status', id: message.id, status: status() })
      return
    case 'stop':
      // What changed is kept for the next launch; the stop says this one ended as it should.
      store?.stop()
      store?.close()
      ctx?.db.close()
      process.exit(0)
  }
})
