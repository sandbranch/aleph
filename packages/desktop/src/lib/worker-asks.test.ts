// A worker the window asks things of (`worker-asks.ts`): each ask numbered
// and answered by its number, whatever order the answers come in, nothing
// asked where the window has no workers, and the worker stopped once it has
// had nothing to do for a while, then started again at the next ask.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { workerAsks } from './worker-asks.js'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

interface Answer {
  seq: number
  doubled: number
}

/** A worker stood in for: it keeps what it is sent, and answers when told. */
class FakeWorker {
  static made: FakeWorker[] = []
  onmessage: ((event: MessageEvent<Answer>) => void) | null = null
  sent: Array<{ message: { seq: number; n: number }; transfer: unknown }> = []
  stopped = false
  constructor() {
    FakeWorker.made.push(this)
  }
  postMessage(message: { seq: number; n: number }, options: { transfer: unknown }) {
    this.sent.push({ message, transfer: options.transfer })
  }
  answer(seq: number) {
    const sent = this.sent.find((s) => s.message.seq === seq)
    this.onmessage?.(new MessageEvent('message', { data: { seq, doubled: (sent?.message.n ?? 0) * 2 } }))
  }
  terminate() {
    this.stopped = true
  }
}

const made = (): Worker => new Worker('stand-in')

describe('a worker asked things', () => {
  it('numbers each ask and gives each its own answer, in whatever order they come', async () => {
    FakeWorker.made = []
    vi.stubGlobal('Worker', FakeWorker)
    const ask = workerAsks<Answer>(made, 5000)
    const buffer = new ArrayBuffer(4)
    const first = ask({ n: 2 }, [buffer])
    const second = ask({ n: 5 })
    const [worker] = FakeWorker.made
    expect(FakeWorker.made).toHaveLength(1)
    expect(worker?.sent).toEqual([
      { message: { n: 2, seq: 1 }, transfer: [buffer] },
      { message: { n: 5, seq: 2 }, transfer: [] },
    ])
    worker?.answer(2)
    worker?.answer(1)
    expect(await first).toEqual({ seq: 1, doubled: 4 })
    expect(await second).toEqual({ seq: 2, doubled: 10 })
  })

  it('answers nothing where the window has no workers', async () => {
    vi.stubGlobal('Worker', undefined)
    expect(await workerAsks<Answer>(made, 5000)({ n: 1 })).toBeNull()
  })

  it('stops the worker once nothing waits on it for a while, and starts another at the next ask', async () => {
    vi.useFakeTimers()
    FakeWorker.made = []
    vi.stubGlobal('Worker', FakeWorker)
    const ask = workerAsks<Answer>(made, 5000)
    const first = ask({ n: 1 })
    const waiting = ask({ n: 3 })
    FakeWorker.made[0]?.answer(1)
    await first
    // One ask still waits: the worker stays.
    vi.advanceTimersByTime(6000)
    expect(FakeWorker.made[0]?.stopped).toBe(false)
    FakeWorker.made[0]?.answer(2)
    await waiting
    vi.advanceTimersByTime(4999)
    expect(FakeWorker.made[0]?.stopped).toBe(false)
    vi.advanceTimersByTime(1)
    expect(FakeWorker.made[0]?.stopped).toBe(true)
    void ask({ n: 4 })
    expect(FakeWorker.made).toHaveLength(2)
    expect(FakeWorker.made[1]?.sent[0]?.message).toEqual({ n: 4, seq: 3 })
  })
})
