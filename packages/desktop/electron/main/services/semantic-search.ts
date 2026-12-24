// Search by meaning, from the main process's side
// (docs/plans/s2-semantic-index.md). One worker per open workspace keeps the
// vectors and runs the model; this starts it, gathers what each change set
// names for it and sends that once the saves settle (EA9,
// docs/plans/ea9-semantic-index-by-change.md), and asks it to search.

import { powerMonitor, utilityProcess, type UtilityProcess } from 'electron'
import { auditSend } from '../audit.js'
import { existsSync } from 'node:fs'
import { availableParallelism, setPriority } from 'node:os'
import { APP_MODEL } from '@aleph/embeddings'
import { envWithClockOffset, type RankInput, type SemanticStatus, now as clockNow } from '@aleph/shared'
import type { Ctx, SemanticPort } from './context.js'
import type { ChangeSetBody } from '../change-sets.js'
import { GatheredChanges } from '../semantic/changes.js'
import { openVectorStore } from '../semantic/vector-store.js'
import type { WorkerReply, WorkerRequest } from '../semantic/worker-protocol.js'

export interface SemanticIndex extends SemanticPort {
  /** A change set went out: what it names that a document reads waits for the next pass. */
  changed(body: ChangeSetBody): void
  /** A save: the next pass follows once the saves settle. */
  saved(): void
  /** The index file was built again (a reload, LR1): the worker reads the new one, and embeds what changed. */
  reopened(): void
  stop(): void
}

export interface SemanticIndexOptions {
  workerPath: string
  indexPath: string
  vectorsPath: string
  /** The open built the index again from the file: the worker checks every vector. */
  rebuilt: boolean
  modelDir: string
  /** The launch goes first: the worker starts this long after the open. */
  startDelayMs: number
  /**
   * A pass, or a slice of a whole one, ended: the pages whose Related and
   * the clauses whose pool it could have changed, for the windows (EA9).
   */
  onPassed?: (related: string[], queries: string[]) => void
}

/** A worker that dies is started again this many times in a session, no more. */
const RESTARTS = 3
/**
 * A pass follows the last save by this long, as the phone's snapshot does
 * (`org-sync/snapshot.ts`): a heading renamed over several saves embeds its
 * rows once (your answer, 2026-10-26).
 */
const PASS_QUIET_MS = 10_000
/** And no later than this after the first save it hasn't taken, while you keep writing. */
const PASS_MAX_WAIT_MS = 60_000
/**
 * On power, with no input for this long, the worker leaves macOS's
 * background band for the rest of a whole pass (your answer, 2026-10-26).
 */
const AWAY_S = 120
/** How often that is asked while a whole pass runs. */
const AWAY_POLL_MS = 15_000
/** Low priority (a nice value), so the first index shares the machine. */
const NICE = 10

const idle = (error: string | null = null): SemanticStatus =>
  ({ model: APP_MODEL.id, indexed: 0, total: 0, indexing: false, error })

export function startSemanticIndex(options: SemanticIndexOptions): SemanticIndex {
  let worker: UtilityProcess | null = null
  let stopped = false
  let restarts = 0
  let failure: string | null = null
  let nextId = 1
  const waiting = new Map<number, { resolve: (reply: WorkerReply) => void; reject: (err: Error) => void }>()
  const gathered = new GatheredChanges()
  /** The first save the worker hasn't heard of, and the last. */
  let firstSave: number | null = null
  let lastSave = 0
  let passTimer: NodeJS.Timeout | null = null
  /** A whole pass runs, and whether the worker is out of the background band for it. */
  let whole = false
  let lifted = false
  let awayPoll: NodeJS.Timeout | null = null

  /** Out of the band while a whole pass runs and you're away from a Mac on power. */
  function band(): void {
    const next = whole && !powerMonitor.isOnBatteryPower() && powerMonitor.getSystemIdleTime() >= AWAY_S
    if (next === lifted) return
    lifted = next
    send({ type: 'band', lifted })
  }
  const onBattery = () => { band() }

  function onWhole(running: boolean): void {
    whole = running
    if (awayPoll !== null) clearInterval(awayPoll)
    awayPoll = running ? setInterval(band, AWAY_POLL_MS) : null
    band()
  }

  const send = (message: WorkerRequest) => {
    auditSend(`semantic:${message.type}`, message)
    worker?.postMessage(message)
  }

  function start(): UtilityProcess | null {
    if (worker !== null || stopped) return worker
    if (restarts > RESTARTS) return null
    // The main process's environment, with its clock's offset (../clock-start.ts).
    const child = utilityProcess.fork(options.workerPath, [], { serviceName: 'Aleph semantic index', env: envWithClockOffset(process.env) })
    worker = child
    child.once('spawn', () => {
      try {
        if (child.pid !== undefined) setPriority(child.pid, NICE)
      } catch {
        // why: a priority is a courtesy; the index works without it.
      }
    })
    child.on('message', (reply: WorkerReply) => {
      if (reply.type === 'whole') {
        onWhole(reply.running)
        return
      }
      if (reply.type === 'passed') {
        options.onPassed?.(reply.related, reply.queries)
        return
      }
      const w = waiting.get(reply.id)
      if (w === undefined) return
      waiting.delete(reply.id)
      w.resolve(reply)
    })
    child.once('exit', (code) => {
      if (worker === child) worker = null
      // A worker started again starts in the band.
      onWhole(false)
      lifted = false
      for (const w of waiting.values()) w.reject(new Error('The semantic index stopped'))
      waiting.clear()
      if (!stopped) {
        restarts++
        failure = `The semantic index stopped (exit ${code})`
        console.error(`[semantic] the worker exited with ${code}`)
      }
    })
    send({
      type: 'start',
      indexPath: options.indexPath,
      vectorsPath: options.vectorsPath,
      modelDir: options.modelDir,
      threads: Math.max(1, Math.floor(availableParallelism() / 2)),
      // A worker started again after a crash checks every vector all the same.
      rebuilt: options.rebuilt,
    })
    // What changed before it started.
    flush()
    return child
  }

  /** Send what was gathered, if the worker runs; otherwise it waits for the start. */
  function flush(): void {
    if (worker === null || gathered.empty) return
    send({ type: 'sync', changes: gathered.take() })
  }

  const delay = setTimeout(start, options.startDelayMs)
  powerMonitor.on('on-battery', onBattery)

  function ask(
    message:
      | { type: 'search'; query: string; limit: number; within?: string[]; kept?: boolean }
      | { type: 'related'; blockId: string; levels: string[][]; decay: number; limit: number }
      | { type: 'similarity'; rows: RankInput[]; cols: RankInput[]; decay: number }
      | { type: 'status' },
  ): Promise<WorkerReply> {
    if (start() === null) return Promise.reject(new Error(failure ?? 'The semantic index is not running'))
    const id = nextId++
    return new Promise((resolve, reject) => {
      waiting.set(id, { resolve, reject })
      send({ ...message, id })
    })
  }

  return {
    async search(query, limit, within) {
      const reply = await ask(within === undefined ? { type: 'search', query, limit } : { type: 'search', query, limit, within: [...within] })
      if (reply.type === 'error') throw new Error(reply.message)
      return reply.type === 'search' ? reply.hits : []
    },
    async pool(query, limit) {
      const reply = await ask({ type: 'search', query, limit, kept: true })
      if (reply.type === 'error') throw new Error(reply.message)
      return reply.type === 'search' ? reply.hits : []
    },
    async related(blockId, levels, decay, limit) {
      const reply = await ask({ type: 'related', blockId, levels, decay, limit })
      if (reply.type === 'error') throw new Error(reply.message)
      return reply.type === 'search' ? reply.hits : []
    },
    async similarity(rows, cols, decay) {
      const reply = await ask({ type: 'similarity', rows, cols, decay })
      if (reply.type === 'error') throw new Error(reply.message)
      return reply.type === 'similarity' ? reply.scores : new Float32Array(rows.length * cols.length).fill(Number.NaN)
    },
    async status() {
      // Not started yet (the launch goes first): nothing to report, and no
      // reason to start it early for a status.
      if (worker === null && !stopped && restarts === 0) return idle()
      try {
        const reply = await ask({ type: 'status' })
        return reply.type === 'status' ? reply.status : idle(failure)
      } catch (err) {
        // why: a worker that won't answer reads as idle, its failure the reason shown.
        return idle(err instanceof Error ? err.message : String(err))
      }
    },
    changed(body) {
      gathered.add(body)
    },
    saved() {
      const now = clockNow()
      firstSave ??= now
      lastSave = now
      if (passTimer !== null) clearTimeout(passTimer)
      const at = Math.min(lastSave + PASS_QUIET_MS, firstSave + PASS_MAX_WAIT_MS)
      passTimer = setTimeout(() => {
        passTimer = null
        firstSave = null
        flush()
      }, Math.max(0, at - now))
    },
    reopened() {
      if (worker !== null) send({ type: 'reopen' })
    },
    stop() {
      stopped = true
      clearTimeout(delay)
      if (passTimer !== null) clearTimeout(passTimer)
      if (awayPoll !== null) clearInterval(awayPoll)
      powerMonitor.off('on-battery', onBattery)
      if (worker !== null) {
        // The worker keeps what changed for the next launch's pass.
        flush()
        send({ type: 'stop' })
        worker = null
      } else if (!gathered.empty && existsSync(options.vectorsPath)) {
        // No worker to hand it to (a quit inside the launch's first
        // seconds, or a worker that died): kept in its file all the same.
        // With no file yet, the next launch builds everything.
        try {
          const store = openVectorStore(options.vectorsPath, APP_MODEL)
          store.addPending(gathered.take())
          store.close()
        } catch (err) {
          console.error('[semantic] what changed could not be kept for the next launch:', err)
        }
      }
    },
  }
}

/** How far the index has got; `model` is null when there is no index (no model). */
export async function semanticStatus(ctx: Ctx): Promise<SemanticStatus> {
  return ctx.semantic === undefined ? { ...idle(), model: null } : ctx.semantic.status()
}
