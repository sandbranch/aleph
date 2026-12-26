// Every random source the app draws from, seeded from a walk's seed, and the
// app's clock pinned (backlog #61). A seeded walk picks its moves with its own
// generator, but the app draws too: a block's id (`newBlockId`) takes random
// bytes from `crypto.getRandomValues`, a placement's id and others come from
// `randomUUID`, and a document's Loro peer from `newPeer`. A take writes its
// rows bucket by bucket, and a bucket is a hash of an id, so the rows a walk
// later picks among came in another order at each run, and a seed walked
// another path every time. Seeded, two runs of a seed make the same moves, and
// a failing seed fails the same way at every run, so it can be traced.
//
// Each device draws from a stream of its own (`actAs`), so what one device
// draws doesn't depend on how often the other drew before it. The clock is
// pinned and still, as the join's walk pins it: a UUIDv7 holds its
// millisecond, so ids repeat only when the clock does.

import { vi } from 'vitest'
import { createRequire, syncBuiltinESMExports } from 'node:module'

/** The minute every seeded walk runs at. */
export const WALK_TIME = Date.UTC(2026, 10, 5, 12)

// The app calls `getRandomValues` on the global `crypto` alone: the module's is a getter, not to be set.
const nodeCrypto = createRequire(import.meta.url)('node:crypto') as { randomUUID: () => string }

/** Mulberry32 over 32-bit words: the stream of bytes one device draws from. */
function words(start: number): () => number {
  let seed = start | 0
  return () => {
    seed = (seed + 0x6d2b79f5) | 0
    let t = seed
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return (t ^ (t >>> 14)) >>> 0
  }
}

/** A stream's start, from the walk's seed and the stream's name (FNV-1a). */
function startOf(seed: number, stream: string): number {
  let h = (0x811c9dc5 ^ seed) >>> 0
  for (const ch of stream) h = Math.imul(h ^ (ch.codePointAt(0) ?? 0), 0x01000193) >>> 0
  return h
}

interface Active {
  seed: number
  streams: Map<string, () => number>
  current: string
}

let active: Active | null = null

/** The next byte of the stream the acting device draws from. */
function nextBytes(view: Uint8Array): void {
  const a = active
  if (a === null) throw new Error('no seeded walk is running')
  let draw = a.streams.get(a.current)
  if (draw === undefined) {
    draw = words(startOf(a.seed, a.current))
    a.streams.set(a.current, draw)
  }
  for (let i = 0; i < view.length; i += 4) {
    const w = draw()
    for (let k = 0; k < 4 && i + k < view.length; k++) view[i + k] = (w >>> (8 * k)) & 0xff
  }
}

function getRandomValues<T extends ArrayBufferView | null>(array: T): T {
  if (array !== null) nextBytes(new Uint8Array(array.buffer, array.byteOffset, array.byteLength))
  return array
}

/** A version 4 UUID from the acting device's stream. */
function randomUUID(): `${string}-${string}-${string}-${string}-${string}` {
  const b = new Uint8Array(16)
  nextBytes(b)
  b[6] = ((b[6] ?? 0) & 0x0f) | 0x40
  b[8] = ((b[8] ?? 0) & 0x3f) | 0x80
  const h = Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('')
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`
}

/**
 * Draws what follows from `stream`'s generator: a device's name, before it
 * writes, takes or opens. Nothing happens with no seeded walk running, so
 * the helpers that call it serve the unseeded tests unchanged.
 */
export function actAs(stream: string): void {
  if (active !== null) active.current = stream
}

/**
 * Runs `fn` with every random source seeded from `seed` and the clock pinned
 * at `WALK_TIME`, and puts them all back after it, whether it ends or throws.
 * What it draws before any `actAs` comes from the stream `walk`.
 */
export async function withSeededSources<T>(seed: number, fn: () => T | Promise<T>): Promise<T> {
  if (active !== null) throw new Error('a seeded walk is running already')
  const realUUID = nodeCrypto.randomUUID
  active = { seed, streams: new Map(), current: 'walk' }
  const spies = [
    vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation(getRandomValues),
    vi.spyOn(globalThis.crypto, 'randomUUID').mockImplementation(randomUUID),
  ]
  // `import { randomUUID } from 'node:crypto'` reads the module's live
  // binding, which follows the module's object once it is synced.
  nodeCrypto.randomUUID = randomUUID
  syncBuiltinESMExports()
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(WALK_TIME)
  try {
    return await fn()
  } finally {
    vi.useRealTimers()
    nodeCrypto.randomUUID = realUUID
    syncBuiltinESMExports()
    for (const spy of spies) spy.mockRestore()
    active = null
  }
}
