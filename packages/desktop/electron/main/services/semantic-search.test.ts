// The semantic index's side in the main process (docs/plans/s2-semantic-index.md, EA9, `semantic-search.ts`),
// with the utility process and the power monitor stood in for and the clock held (MB12, docs/test-audit.md):
// when the worker starts, when a pass follows the saves, how it starts again, when it leaves the background
// band, and what a stop keeps for the next launch.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { APP_MODEL } from '@aleph/embeddings'
import { present, type SemanticStatus } from '@aleph/shared'
import type { ChangeSetBody } from '../change-sets.js'
import Database from 'better-sqlite3'
import type { Ctx } from './context.js'
import type { SemanticIndexOptions } from './semantic-search.js'
import type { WorkerReply, WorkerRequest } from '../semantic/worker-protocol.js'

const { forks, power, fork } = vi.hoisted(() => {
  type Listener = (...args: unknown[]) => void
  /** A utility process that records what it is sent. */
  class FakeChild {
    pid: number | undefined = undefined
    sent: WorkerRequest[] = []
    private listeners = new Map<string, Listener[]>()
    on(event: string, listener: Listener): this {
      this.listeners.set(event, [...(this.listeners.get(event) ?? []), listener])
      return this
    }
    once(event: string, listener: Listener): this {
      return this.on(event, listener)
    }
    emit(event: string, ...args: unknown[]): void {
      for (const listener of this.listeners.get(event) ?? []) listener(...args)
    }
    postMessage(message: WorkerRequest): void {
      this.sent.push(message)
    }
  }
  const forks: FakeChild[] = []
  const listeners = new Map<string, Listener[]>()
  const power = {
    onBattery: false,
    idleSeconds: 0,
    isOnBatteryPower: () => power.onBattery,
    getSystemIdleTime: () => power.idleSeconds,
    on: (event: string, listener: Listener) => void listeners.set(event, [...(listeners.get(event) ?? []), listener]),
    off: (event: string, listener: Listener) =>
      void listeners.set(
        event,
        (listeners.get(event) ?? []).filter((l) => l !== listener),
      ),
    fire: (event: string) => {
      for (const listener of listeners.get(event) ?? []) listener()
    },
    count: (event: string) => (listeners.get(event) ?? []).length,
    reset: () => {
      listeners.clear()
    },
  }
  const fork = vi.fn<(path: string, args: string[], options: { serviceName: string }) => FakeChild>(() => {
    const child = new FakeChild()
    forks.push(child)
    return child
  })
  return { forks, power, fork }
})

vi.mock('electron', () => ({ powerMonitor: power, utilityProcess: { fork } }))

const forkAt = (n: number) => present(forks[n])

const { openVectorStore } = await import('../semantic/vector-store.js')
const { semanticStatus, startSemanticIndex } = await import('./semantic-search.js')

let dir: string
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'aleph-semantic-search-'))
  forks.length = 0
  power.reset()
  fork.mockClear()
  power.onBattery = false
  power.idleSeconds = 0
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  rmSync(dir, { recursive: true, force: true })
})

const DELAY = 5_000
const options = () => ({
  workerPath: '/worker.js',
  indexPath: join(dir, 'index.db'),
  vectorsPath: join(dir, 'vectors.db'),
  rebuilt: true,
  modelDir: '/models',
  startDelayMs: DELAY,
})
const body = (blocks: string[]): ChangeSetBody => ({
  blocks,
  lists: [],
  places: [],
  tags: [],
  tagNames: [],
  fields: [],
  refs: [],
  queries: [],
  results: [],
  related: [],
  globals: [],
})
const types = (child: { sent: WorkerRequest[] }) => child.sent.map((m) => m.type)

/** An index started and its worker forked, past the launch's delay. */
function running(over: Partial<SemanticIndexOptions> = {}) {
  const index = startSemanticIndex({ ...options(), ...over })
  vi.advanceTimersByTime(over.startDelayMs ?? DELAY)
  const child = forkAt(0)
  return { index, child }
}

/** The reply the worker gives the request sent last. */
function answer(child: { sent: WorkerRequest[]; emit: (event: string, ...args: unknown[]) => void }, make: (id: number) => WorkerReply): void {
  const last = child.sent.at(-1)
  if (last === undefined || !('id' in last)) throw new Error('the last message asked nothing')
  child.emit('message', make(last.id))
}

describe('the worker starting', () => {
  it('is forked after the launch’s delay, and told where everything is', () => {
    const index = startSemanticIndex(options())
    vi.advanceTimersByTime(DELAY - 1)
    expect(fork).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(fork).toHaveBeenCalledWith('/worker.js', [], {
      serviceName: 'Aleph semantic index',
      env: expect.objectContaining({ ALEPH_CLOCK_OFFSET: '0' }) as unknown,
    })
    expect(forkAt(0).sent[0]).toMatchObject({
      type: 'start',
      indexPath: options().indexPath,
      vectorsPath: options().vectorsPath,
      modelDir: '/models',
      rebuilt: true,
    })
    index.stop()
  })

  it('sends what changed before it started, right after the start', () => {
    const index = startSemanticIndex(options())
    index.changed(body(['a', 'b']))
    index.changed(body(['b', 'c']))
    vi.advanceTimersByTime(DELAY)
    const sent = forkAt(0).sent
    expect(sent.map((m) => m.type)).toEqual(['start', 'sync'])
    expect(sent[1]).toMatchObject({ type: 'sync', changes: { blocks: ['a', 'b', 'c'] } })
    index.stop()
  })

  it('reports no work, and starts nothing, when asked its status before the launch’s delay', async () => {
    const index = startSemanticIndex(options())
    expect(await index.status()).toEqual({ model: APP_MODEL.id, indexed: 0, total: 0, indexing: false, error: null })
    expect(fork).not.toHaveBeenCalled()
    index.stop()
  })

  it('is never started by a stop inside the launch’s first seconds', () => {
    const index = startSemanticIndex(options())
    index.stop()
    vi.advanceTimersByTime(DELAY * 2)
    expect(fork).not.toHaveBeenCalled()
  })
})

describe('a pass after the saves', () => {
  it('follows the last save by ten seconds', () => {
    const { index, child } = running()
    index.changed(body(['a']))
    index.saved()
    vi.advanceTimersByTime(9_999)
    expect(types(child)).toEqual(['start'])
    vi.advanceTimersByTime(1)
    expect(types(child)).toEqual(['start', 'sync'])
    index.stop()
  })

  it('waits another ten seconds after each save, no later than sixty after the first', () => {
    const { index, child } = running()
    index.changed(body(['a']))
    // A save every five seconds: each puts the pass back, until sixty seconds from the first.
    for (let at = 0; at < 55_000; at += 5_000) {
      index.saved()
      vi.advanceTimersByTime(5_000)
      expect(types(child), `at ${String(at)}`).toEqual(['start'])
    }
    index.saved()
    vi.advanceTimersByTime(4_999)
    expect(types(child)).toEqual(['start'])
    vi.advanceTimersByTime(1)
    expect(types(child)).toEqual(['start', 'sync'])
    index.stop()
  })

  it('sends nothing for a save with nothing gathered, and each pass takes what was gathered once', () => {
    const { index, child } = running()
    index.saved()
    vi.advanceTimersByTime(10_000)
    expect(types(child)).toEqual(['start'])
    index.changed(body(['a']))
    index.saved()
    vi.advanceTimersByTime(10_000)
    index.saved()
    vi.advanceTimersByTime(10_000)
    expect(child.sent.filter((m) => m.type === 'sync')).toHaveLength(1)
    index.stop()
  })

  it('counts the sixty seconds from the first save no pass has taken', () => {
    const { index, child } = running()
    index.changed(body(['a']))
    index.saved()
    vi.advanceTimersByTime(10_000)
    vi.advanceTimersByTime(120_000)
    index.changed(body(['b']))
    index.saved()
    vi.advanceTimersByTime(9_999)
    expect(child.sent.filter((m) => m.type === 'sync')).toHaveLength(1)
    vi.advanceTimersByTime(1)
    expect(child.sent.filter((m) => m.type === 'sync')).toHaveLength(2)
    index.stop()
  })
})

describe('a worker that dies', () => {
  it('rejects what it was asked, and the next ask starts another', async () => {
    const { index, child } = running()
    const asked = index.status()
    child.emit('exit', 9)
    await expect(asked).resolves.toMatchObject({ indexing: false, error: 'The semantic index stopped' })
    const again = index.status()
    expect(forks).toHaveLength(2)
    answer(forkAt(1), (id) => ({ type: 'status', id, status: { model: 'm', indexed: 3, total: 4, indexing: true, error: null } satisfies SemanticStatus }))
    expect(await again).toMatchObject({ indexed: 3, total: 4 })
    index.stop()
  })

  it('is started again three times at most, and reports why after', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { index } = running()
    for (let died = 0; died < 4; died++) {
      const asked = index.status()
      present(forks.at(-1)).emit('exit', 7)
      await asked
    }
    expect(forks).toHaveLength(4)
    expect(await index.status()).toMatchObject({ error: 'The semantic index stopped (exit 7)' })
    expect(forks).toHaveLength(4)
    await expect(index.search('anything', 5)).rejects.toThrow('The semantic index stopped (exit 7)')
    index.stop()
  })

  it('starts again with the changes gathered since', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { index, child } = running()
    child.emit('exit', 1)
    index.changed(body(['late']))
    const asked = index.status()
    expect(forks).toHaveLength(2)
    expect(types(forkAt(1))).toEqual(['start', 'sync', 'status'])
    answer(forkAt(1), (id) => ({ type: 'status', id, status: { model: 'm', indexed: 0, total: 0, indexing: false, error: null } }))
    await asked
    index.stop()
  })
})

describe('the background band', () => {
  const bands = (child: { sent: WorkerRequest[] }) => child.sent.filter((m) => m.type === 'band')

  it('lifts for a whole pass when you are away on power, and drops back when the pass ends', () => {
    const { index, child } = running()
    power.idleSeconds = 120
    child.emit('message', { type: 'whole', running: true })
    expect(bands(child)).toEqual([{ type: 'band', lifted: true }])
    child.emit('message', { type: 'whole', running: false })
    expect(bands(child)).toEqual([
      { type: 'band', lifted: true },
      { type: 'band', lifted: false },
    ])
    index.stop()
  })

  it('stays in the band while you are at the Mac or on the battery', () => {
    const { index, child } = running()
    power.idleSeconds = 119
    child.emit('message', { type: 'whole', running: true })
    expect(bands(child)).toEqual([])
    power.idleSeconds = 600
    power.onBattery = true
    vi.advanceTimersByTime(15_000)
    expect(bands(child)).toEqual([])
    index.stop()
  })

  it('is asked again every fifteen seconds while a whole pass runs', () => {
    const { index, child } = running()
    child.emit('message', { type: 'whole', running: true })
    expect(bands(child)).toEqual([])
    power.idleSeconds = 200
    vi.advanceTimersByTime(14_999)
    expect(bands(child)).toEqual([])
    vi.advanceTimersByTime(1)
    expect(bands(child)).toEqual([{ type: 'band', lifted: true }])
    // The pass ends: no more asking.
    child.emit('message', { type: 'whole', running: false })
    expect(bands(child)).toHaveLength(2)
    power.idleSeconds = 0
    vi.advanceTimersByTime(60_000)
    expect(bands(child)).toHaveLength(2)
    index.stop()
  })

  it('drops back at once when the Mac goes on the battery', () => {
    const { index, child } = running()
    power.idleSeconds = 300
    child.emit('message', { type: 'whole', running: true })
    expect(bands(child)).toHaveLength(1)
    power.onBattery = true
    power.fire('on-battery')
    expect(bands(child)).toEqual([
      { type: 'band', lifted: true },
      { type: 'band', lifted: false },
    ])
    index.stop()
    expect(power.count('on-battery')).toBe(0)
  })

  it('starts a worker started again in the band', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { index, child } = running()
    power.idleSeconds = 300
    child.emit('message', { type: 'whole', running: true })
    child.emit('exit', 1)
    void index.status()
    expect(bands(forkAt(1))).toEqual([])
    // The whole pass is not running in the new worker until it says so.
    vi.advanceTimersByTime(60_000)
    expect(bands(forkAt(1))).toEqual([])
    // When it does, it is lifted afresh.
    forkAt(1).emit('message', { type: 'whole', running: true })
    expect(bands(forkAt(1))).toEqual([{ type: 'band', lifted: true }])
    index.stop()
  })
})

describe('what it asks and hears', () => {
  it('answers a search with the hits, and throws the worker’s error', async () => {
    const { index, child } = running()
    const found = index.search('boats', 3, ['a', 'b'])
    expect(child.sent.at(-1)).toMatchObject({ type: 'search', query: 'boats', limit: 3, within: ['a', 'b'] })
    answer(child, (id) => ({ type: 'search', id, hits: [{ blockId: 'a', score: 0.9 }] }))
    expect(await found).toEqual([{ blockId: 'a', score: 0.9 }])
    const failing = index.search('boats', 3)
    expect(child.sent.at(-1)).not.toHaveProperty('within')
    answer(child, (id) => ({ type: 'error', id, message: 'the model is missing' }))
    await expect(failing).rejects.toThrow('the model is missing')
    index.stop()
  })

  it('asks for a clause’s pool as a kept search', async () => {
    const { index, child } = running()
    const pool = index.pool('boats', 10)
    expect(child.sent.at(-1)).toMatchObject({ type: 'search', query: 'boats', limit: 10, kept: true })
    answer(child, (id) => ({ type: 'search', id, hits: [] }))
    expect(await pool).toEqual([])
    index.stop()
  })

  it('hands a pass’s pages and clauses to its listener, and the status as the worker gives it', async () => {
    const passed: Array<[string[], string[]]> = []
    const { index, child } = running({ onPassed: (related, queries) => void passed.push([related, queries]) })
    child.emit('message', { type: 'passed', related: ['p1'], queries: ['boats'] })
    expect(passed).toEqual([[['p1'], ['boats']]])
    const status = index.status()
    answer(child, (id) => ({ type: 'status', id, status: { model: 'm', indexed: 1, total: 2, indexing: true, error: null } }))
    expect(await status).toEqual({ model: 'm', indexed: 1, total: 2, indexing: true, error: null })
    index.stop()
  })

  it('tells a running worker the index file was built again, and nothing when none runs', () => {
    const index = startSemanticIndex(options())
    index.reopened()
    vi.advanceTimersByTime(DELAY)
    expect(types(forkAt(0))).toEqual(['start'])
    index.reopened()
    expect(types(forkAt(0))).toEqual(['start', 'reopen'])
    index.stop()
  })
})

describe('a stop', () => {
  it('hands a running worker what was gathered, then stops it', () => {
    const { index, child } = running()
    index.changed(body(['a']))
    index.stop()
    expect(types(child)).toEqual(['start', 'sync', 'stop'])
  })

  it('keeps what was gathered in the vectors file when no worker runs', () => {
    const index = startSemanticIndex(options())
    const store = openVectorStore(options().vectorsPath, APP_MODEL)
    store.close()
    index.changed({ ...body(['a', 'b']), renamed: ['a'] })
    index.stop()
    const after = openVectorStore(options().vectorsPath, APP_MODEL)
    expect(after.pending().changes).toEqual({ blocks: ['a', 'b'], renamed: ['a'], moved: [], lists: [] })
    after.close()
  })

  it('leaves no vectors file behind when there is none yet', () => {
    const index = startSemanticIndex(options())
    index.changed(body(['a']))
    index.stop()
    expect(() => {
      openVectorStore(options().vectorsPath, APP_MODEL).close()
    }).not.toThrow()
    const fresh = openVectorStore(options().vectorsPath, APP_MODEL)
    expect(fresh.pending().changes.blocks).toEqual([])
    fresh.close()
  })
})

describe('the status behind Settings’ bar', () => {
  it('reads no model when there is no index, and what the index says otherwise', async () => {
    const db = new Database(':memory:')
    const ctx: Ctx = { db, requestOrgSync: () => {} }
    expect(await semanticStatus(ctx)).toEqual({ model: null, indexed: 0, total: 0, indexing: false, error: null })
    const said: SemanticStatus = { model: 'm', indexed: 2, total: 9, indexing: true, error: null }
    const { index, child } = running()
    const status = semanticStatus({ ...ctx, semantic: index })
    answer(child, (id) => ({ type: 'status', id, status: said }))
    expect(await status).toEqual(said)
    index.stop()
    db.close()
  })
})
