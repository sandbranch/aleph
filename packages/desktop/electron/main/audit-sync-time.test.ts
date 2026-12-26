// A scope's synchronous time beside its wall time (audit-sync-time.ts,
// backlog #173), read as a probe reads it: the audit's switch on, its
// counters taken after the work.
import { setTimeout as sleep } from 'node:timers/promises'
import { beforeAll, describe, expect, it, vi } from 'vitest'
import type { AuditMain, AuditScopeTally } from '@aleph/shared'
import { present } from '@aleph/shared'

let auditScope: <T>(scope: string, fn: () => T) => T
let take: () => AuditMain

beforeAll(async () => {
  vi.stubEnv('ALEPH_AUDIT', '1')
  vi.spyOn(console, 'log').mockImplementation(() => {})
  const audit = await import('./audit.js')
  auditScope = audit.auditScope
  // The window's IPC and the app's events are none of this test's.
  const electron: unknown = { app: { on: () => {} }, ipcMain: { handle: () => {}, on: () => {} } }
  audit.installAudit(electron as Parameters<typeof audit.installAudit>[0])
  const handle = Reflect.get(globalThis, '__alephAudit') as { take(): AuditMain }
  take = () => handle.take()
})

/** Hold the thread for `ms`. */
function hold(ms: number): void {
  const until = performance.now() + ms
  while (performance.now() < until);
}

const HOLD = 40
const WAIT = 400

const scopeOf = (taken: AuditMain, name: string): AuditScopeTally & { syncMs: number } => {
  const t = present(taken.scopes[name])
  return { ...t, syncMs: present(t.syncMs) }
}

describe('a scope’s synchronous time', () => {
  it('counts what a synchronous scope ran', () => {
    take()
    auditScope('job', () => {
      hold(HOLD)
    })
    const job = scopeOf(take(), 'job')
    expect(job.syncMs).toBeGreaterThanOrEqual(HOLD - 1)
    expect(job.syncMs).toBeLessThanOrEqual(job.ms)
  })

  it('counts an asynchronous handler’s call and its continuations, and leaves its wait out', async () => {
    take()
    const done = auditScope('ipc:read', async () => {
      hold(HOLD)
      await sleep(WAIT)
      hold(HOLD)
      await Promise.resolve()
      hold(HOLD)
    })
    // Work of another's while it waits is not its own.
    await sleep(WAIT / 4)
    hold(WAIT / 2)
    await done
    const read = scopeOf(take(), 'ipc:read')
    expect(read.ms).toBeGreaterThanOrEqual(WAIT + 3 * HOLD - 1)
    expect(read.syncMs).toBeGreaterThanOrEqual(3 * HOLD - 1)
    expect(read.ms - read.syncMs).toBeGreaterThanOrEqual(WAIT - 1)
  })

  it('counts a scope inside another in both, and sums a scope’s runs', async () => {
    take()
    await auditScope('outer', async () => {
      hold(HOLD)
      await sleep(10)
      await auditScope('inner', async () => {
        hold(HOLD)
        await sleep(10)
        hold(HOLD)
      })
    })
    auditScope('inner', () => {
      hold(HOLD)
    })
    const taken = take()
    const outer = scopeOf(taken, 'outer')
    const inner = scopeOf(taken, 'inner')
    expect(inner.count).toBe(2)
    expect(inner.syncMs).toBeGreaterThanOrEqual(3 * HOLD - 1)
    expect(outer.syncMs).toBeGreaterThanOrEqual(3 * HOLD - 1)
    // The run of `inner` after `outer` settled is none of `outer`'s.
    expect(outer.syncMs).toBeLessThanOrEqual(outer.ms)
  })

  it('counts no more once the call settled, a timer it left running included', async () => {
    take()
    let left: Promise<void> = Promise.resolve()
    await auditScope('write', async () => {
      left = sleep(20).then(() => {
        hold(WAIT)
      })
      await Promise.resolve()
    })
    await left
    expect(scopeOf(take(), 'write').syncMs).toBeLessThan(WAIT)
  })
})
