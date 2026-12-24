// What a write and its twin share (write-line.test.ts, tag-deletion.test.ts;
// MB18 of the test audit): ids drawn from one counter behind both makers, the
// clock fixed, and every table of an index read as JSON. A test sets the
// counter to the same number before each of the two runs, and the two indexes
// then hold row for row what the same write leaves. The phone's fixtures
// (snapshot.test.ts) draw their ids the same way, so every run writes them
// byte for byte (backlog #1820).

import { vi } from 'vitest'
import type { Database } from 'better-sqlite3'

export interface Drawn {
  n: number
}

/** `node:crypto` with `randomUUID` drawn from `drawn`: the factory of the test's `vi.mock('node:crypto', …)`. */
export function withDrawnIds<T extends object>(real: T, drawn: Drawn): T & { randomUUID: () => string } {
  return { ...real, randomUUID: () => `d0000000-0000-4000-a000-${(++drawn.n).toString(16).padStart(12, '0')}` }
}

/** The clock fixed to one moment, and a block's id taking its last bytes from `drawn` (`newBlockId`). */
export function fixClockAndDrawBytes(drawn: Drawn): void {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(2026, 10, 21, 9, 0, 0))
  drawBytes(drawn)
}

/** Random bytes drawn from `drawn`'s counter, so a block's id (`newBlockId`) is the same at every run. */
export function drawBytes(drawn: Drawn): void {
  vi.spyOn(globalThis.crypto, 'getRandomValues').mockImplementation((bytes) => {
    const view = bytes as unknown as Uint8Array
    let n = ++drawn.n
    for (let i = view.length - 1; i >= 0; i--) {
      view[i] = n % 256
      n = Math.floor(n / 256)
    }
    return bytes
  })
}

/**
 * Every table of the index, each row as JSON, in a stable order. A full-text
 * index keeps its rows in tables of its own, whose layout follows the order of
 * its writes: it is read by its rows. `leaveOut` names logs that only grow.
 */
export function everyTable(db: Database, leaveOut: readonly string[] = []): Record<string, string[]> {
  const all = db.prepare("SELECT name, sql FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as Array<{
    name: string
    sql: string
  }>
  const virtual = all.filter((t) => t.sql.startsWith('CREATE VIRTUAL')).map((t) => t.name)
  const out: Record<string, string[]> = {}
  for (const { name } of all) {
    if (virtual.some((v) => name === v || name.startsWith(`${v}_`)) || leaveOut.includes(name)) continue
    out[name] = (db.prepare(`SELECT * FROM "${name}"`).all() as object[]).map((r) => JSON.stringify(r)).sort()
  }
  for (const name of virtual) out[name] = (db.prepare(`SELECT rowid, * FROM "${name}"`).all() as object[]).map((r) => JSON.stringify(r)).sort()
  return out
}
