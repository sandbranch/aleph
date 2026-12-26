// The efficiency audit's counters, in the main process
// (docs/plans/efficiency-audit.md, EA1).
//
//   ALEPH_AUDIT=1
//   ALEPH_AUDIT_PROFILE=1   with it, the main process's CPU profile from its start
//
// With the switch on, every IPC call and round trip, every SQL statement
// run, every file written, renamed, removed or read, every git command
// History runs, and every message to a window is counted, with its time and
// size, under the scope that made it: `ipc:<channel>` for a call, or the
// name a background job runs under (`auditScope`), with each scope's wall
// time and the time its code ran (`audit-sync-time.ts`). A probe reads them from
// `globalThis.__alephAudit` (`take` returns what happened since the last
// one). With it off nothing is patched, and `auditScope` and `auditCall`
// call straight through.

import { AsyncLocalStorage } from 'node:async_hooks'
import fs from 'node:fs'
import { Session } from 'node:inspector'
import { syncBuiltinESMExports } from 'node:module'
import { basename } from 'node:path'
import { monitorEventLoopDelay, type IntervalHistogram } from 'node:perf_hooks'
import Database from 'better-sqlite3'
import type { Statement } from 'better-sqlite3'
// Types alone: the services that import this module also run outside
// Electron (`pnpm backlog`), where 'electron' has no `app` to import.
import type { App, IpcMain } from 'electron'
import type { AuditFile, AuditIpcCall, AuditMain, AuditScopeTally, AuditSql, AuditTally } from '@aleph/shared'
import { size } from './audit-size.js'
import { syncTimer, type ScopeRun } from './audit-sync-time.js'
import { partialIndexes, planOf, wholeScans } from './db/whole-scans.js'
import { present } from '@aleph/shared'

const AUDIT = process.env['ALEPH_AUDIT'] === '1'

/**
 * Background jobs that tick with nothing pressed: their work is counted, and
 * doesn't keep a probe waiting for quiet (`quietFor`).
 */
const TICKS = new Set(['watch-poll', 'captures-poll', 'activity-sample'])

const scopes = AUDIT ? new AsyncLocalStorage<ScopeRun>() : null
const timer = scopes === null ? null : syncTimer(() => scopes.getStore())

/**
 * How late the event loop ran a 10 ms timer, at worst (EA15): the longest
 * the main process was held at once, whatever held it. Reset with the
 * counters.
 */
const held: IntervalHistogram | null = AUDIT ? monitorEventLoopDelay({ resolution: 10 }) : null

/**
 * The main process's CPU profile from the moment the counters go in, for a
 * probe of the launch (EA15b part 6): a probe attaches after the workspace
 * has opened, so only a profile started here holds the open.
 */
let launch: Session | null = null

function startLaunchProfile(): void {
  if (process.env['ALEPH_AUDIT_PROFILE'] !== '1') return
  const session = new Session()
  session.connect()
  session.post('Profiler.enable')
  session.post('Profiler.setSamplingInterval', { interval: 500 })
  session.post('Profiler.start')
  launch = session
}

/** Stop the launch's profile and write it to `path`; false with none running. */
function writeLaunchProfile(path: string): Promise<boolean> {
  const session = launch
  if (session === null) return Promise.resolve(false)
  launch = null
  return new Promise(resolve => {
    session.post('Profiler.stop', (err, got) => {
      if (err === null) fs.writeFileSync(path, JSON.stringify(got.profile))
      session.disconnect()
      resolve(err === null)
    })
  })
}

const OUTSIDE = '(none)'

function currentScope(): string {
  return scopes?.getStore()?.scope ?? OUTSIDE
}

interface SqlCount extends AuditSql {
  /** The last run's text and arguments, to explain its plan with. */
  source: string
  args: unknown[]
  database: Database.Database
}

type GitTally = AuditTally & { bytes: number; scopes: Record<string, number> }

interface State {
  since: number
  calls: Map<string, AuditIpcCall>
  trips: Map<string, AuditIpcCall>
  sql: Map<string, SqlCount>
  files: Map<string, AuditFile>
  git: Map<string, GitTally>
  sends: Map<string, { count: number; bytes: number }>
  scopes: Map<string, AuditScopeTally>
}

function fresh(): State {
  return {
    since: performance.now(),
    calls: new Map(),
    trips: new Map(),
    sql: new Map(),
    files: new Map(),
    git: new Map(),
    sends: new Map(),
    scopes: new Map(),
  }
}

let state = fresh()
/** When the last work outside the ticks happened. */
let lastBusy = performance.now()
/** Counting stops while the audit asks SQLite for its plans. */
let paused = false
/** Plans already asked, by statement. */
const plans = new Map<string, { scans: string[]; whole: string[] }>()

function busy(scope: string): void {
  if (!TICKS.has(scope)) lastBusy = performance.now()
}

function tally<T extends AuditTally>(map: Map<string, T>, key: string, make: () => T, ms: number): T {
  let t = map.get(key)
  if (t === undefined) {
    t = make()
    map.set(key, t)
  }
  t.count += 1
  t.ms += ms
  return t
}

function settle<T>(out: T, done: (value: unknown) => void): T {
  if (out instanceof Promise) {
    return out.then<unknown>(
      (v: unknown) => {
        done(v)
        return v
      },
      (err: unknown) => {
        done(undefined)
        throw err
      },
    ) as T
  }
  done(out)
  return out
}

/**
 * Run `fn` as the background job `scope`: what it does, and what it starts,
 * is counted under that name. An async `fn` is timed until it settles: its
 * wall time, and of it the time its code ran (`syncMs`).
 */
export function auditScope<T>(scope: string, fn: () => T): T {
  if (scopes === null || timer === null) return fn()
  const start = performance.now()
  const run = timer.run(scope, scopes.getStore())
  return scopes.run(run, () =>
    timer.within(run, () =>
      settle(fn(), () => {
        const syncMs = timer.settle(run)
        const t = tally<AuditScopeTally>(state.scopes, scope, () => ({ count: 0, ms: 0 }), performance.now() - start)
        t.syncMs = (t.syncMs ?? 0) + syncMs
        busy(scope)
      }),
    ),
  )
}

/** One call through `aleph:invoke`, under the scope `ipc:<channel>`. */
export function auditCall<T>(channel: string, args: unknown, fn: () => T): T {
  if (scopes === null) return fn()
  const start = performance.now()
  return auditScope(`ipc:${channel}`, () =>
    settle(fn(), value => {
      const t = tally(state.calls, channel, () => ({ count: 0, ms: 0, bytesIn: 0, bytesOut: 0 }), performance.now() - start)
      t.bytesIn += size(args)
      t.bytesOut += size(value)
    }),
  )
}

/** A git command History ran: its subcommand, time and bytes in and out. */
export function auditGit(args: readonly string[], ms: number, bytes: number): void {
  if (scopes === null || paused) return
  const scope = currentScope()
  const t = tally(state.git, args[0] ?? '?', (): GitTally => ({ count: 0, ms: 0, bytes: 0, scopes: {} }), ms)
  t.bytes += bytes
  t.scopes[scope] = (t.scopes[scope] ?? 0) + 1
  busy(scope)
}

/** SQL texts with a placeholder list as long as their input count as one. */
function sqlKey(sql: string): string {
  return sql.replace(/\?(\s*,\s*\?)+/g, '?…').replace(/\s+/g, ' ').trim()
}

function countSql(stmt: Statement, ms: number, args: unknown[], changes: number, rows: number): void {
  if (paused) return
  const scope = currentScope()
  const db = (stmt as unknown as { database: Database.Database }).database
  const name = basename(db.name)
  const key = `${name}\u0000${sqlKey(stmt.source)}`
  let t = state.sql.get(key)
  if (t === undefined) {
    t = { sql: sqlKey(stmt.source), db: name, count: 0, ms: 0, changes: 0, rows: 0, scopes: {}, source: stmt.source, args, database: db }
    state.sql.set(key, t)
  }
  t.count += 1
  t.ms += ms
  t.changes += changes
  t.rows += rows
  t.source = stmt.source
  t.args = args
  t.database = db
  t.scopes[scope] = (t.scopes[scope] ?? 0) + 1
  busy(scope)
}

function patchSql(): void {
  const probe = new Database(':memory:')
  const proto = Object.getPrototypeOf(probe.prepare('SELECT 1')) as Record<string, (...a: unknown[]) => unknown>
  probe.close()
  const run = present(proto['run'])
  const get = present(proto['get'])
  const all = present(proto['all'])
  const iterate = present(proto['iterate'])
  proto['run'] = function (this: Statement, ...args: unknown[]) {
    const start = performance.now()
    const out = run.apply(this, args) as { changes: number }
    countSql(this, performance.now() - start, args, out.changes, 0)
    return out
  }
  proto['get'] = function (this: Statement, ...args: unknown[]) {
    const start = performance.now()
    const out = get.apply(this, args)
    countSql(this, performance.now() - start, args, 0, out === undefined ? 0 : 1)
    return out
  }
  proto['all'] = function (this: Statement, ...args: unknown[]) {
    const start = performance.now()
    const out = all.apply(this, args) as unknown[]
    countSql(this, performance.now() - start, args, 0, out.length)
    return out
  }
  proto['iterate'] = function (this: Statement, ...args: unknown[]) {
    const start = performance.now()
    const it = iterate.apply(this, args) as IterableIterator<unknown>
    let ms = performance.now() - start
    let rows = 0
    let counted = false
    const end = () => {
      if (counted) return
      counted = true
      countSql(this, ms, args, 0, rows)
    }
    return {
      next() {
        const s = performance.now()
        const r = it.next()
        ms += performance.now() - s
        if (r.done === true) end()
        else rows += 1
        return r
      },
      return(value?: unknown) {
        end()
        return it.return?.(value) ?? { done: true, value }
      },
      [Symbol.iterator]() {
        return this
      },
    }
  }
  const exec = Database.prototype.exec
  Database.prototype.exec = function (this: Database.Database, source: string) {
    const start = performance.now()
    const out = exec.call(this, source)
    countSql({ source, database: this } as unknown as Statement, performance.now() - start, [], 0, 0)
    return out
  }
}

/** Each database's partial indexes, asked once. */
const partials = new WeakMap<Database.Database, Set<string>>()

/**
 * A statement's scans: every table its plan reads whole (`SCAN t`), and of
 * those the large tables no gesture may read whole, by the rule
 * `statement-scans.test.ts` holds (`db/whole-scans.ts`).
 */
function scansOf(t: SqlCount): { scans: string[]; whole: string[] } {
  const key = `${t.db}\u0000${t.sql}`
  const known = plans.get(key)
  if (known !== undefined) return known
  let found = { scans: [] as string[], whole: [] as string[] }
  if (/^\s*(SELECT|WITH|UPDATE|DELETE|INSERT)/i.test(t.sql) && t.database.open) {
    paused = true
    try {
      // A table its run made and dropped since (the writer's temporary triggers' tables) has no plan.
      const plan = planOf(t.database, t.source, t.args)
      let partial = partials.get(t.database)
      if (partial === undefined) {
        partial = partialIndexes(t.database)
        partials.set(t.database, partial)
      }
      found = {
        scans: plan.filter(d => d.startsWith('SCAN ') && !d.startsWith('SCAN CONSTANT ROW')).map(d => d.slice('SCAN '.length)),
        whole: wholeScans(t.source, plan, partial),
      }
    } finally {
      paused = false
    }
  }
  plans.set(key, found)
  return found
}

type FileOp = AuditFile['op']

function countFile(op: FileOp, path: unknown, bytes: number, ms: number): void {
  if (paused) return
  const scope = currentScope()
  const p = typeof path === 'string' ? path : path instanceof URL ? path.pathname : Buffer.isBuffer(path) ? path.toString() : `fd ${String(path)}`
  const t = tally<AuditFile>(state.files, `${op}\u0000${p}`, () => ({ op, path: p, count: 0, bytes: 0, ms: 0, scopes: {} }), ms)
  t.bytes += bytes
  t.scopes[scope] = (t.scopes[scope] ?? 0) + 1
  busy(scope)
}

function bytesOf(data: unknown): number {
  if (typeof data === 'string') return Buffer.byteLength(data)
  if (ArrayBuffer.isView(data)) return data.byteLength
  return 0
}

function patchFiles(): void {
  const f = fs as unknown as Record<string, (...a: unknown[]) => unknown>
  // Taken before the patch, so asking a landed file's size counts nothing.
  const statOf = fs.statSync
  /** The size of the file at `to` now: 0 for no file, or one gone (EA15c). */
  const landed = (to: unknown): number => {
    try {
      const st = statOf(to as fs.PathLike, { throwIfNoEntry: false })
      return st?.isFile() === true ? st.size : 0
    } catch {
      // why: a file the audit can't read the size of landed nothing it can count.
      return 0
    }
  }
  const sync = (name: string, op: FileOp, bytes: (args: unknown[], out: unknown) => number = () => 0) => {
    const inner = present(f[name])
    f[name] = function (...args: unknown[]) {
      const start = performance.now()
      const out = inner.apply(fs, args)
      countFile(op, args[0], bytes(args, out), performance.now() - start)
      return out
    }
  }
  sync('writeFileSync', 'write', a => bytesOf(a[1]))
  sync('appendFileSync', 'append', a => bytesOf(a[1]))
  sync('writeSync', 'write', a => bytesOf(a[1]))
  // A rename counts at its source, as every op does, and lands at its
  // destination with the file's size there: a save renames its file into
  // the folder, and would otherwise count no byte of it (EA15c).
  const renameSync = present(f['renameSync'])
  f['renameSync'] = function (...args: unknown[]) {
    const start = performance.now()
    const out = renameSync.apply(fs, args)
    const ms = performance.now() - start
    countFile('rename', args[0], 0, ms)
    countFile('land', args[1], landed(args[1]), 0)
    return out
  }
  sync('copyFileSync', 'copy')
  sync('rmSync', 'remove')
  sync('unlinkSync', 'remove')
  sync('readFileSync', 'read', (_a, out) => bytesOf(out))
  sync('statSync', 'stat')
  sync('existsSync', 'stat')
  sync('readdirSync', 'list')

  const p = fs.promises as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
  const later = (name: string, op: FileOp, bytes: (args: unknown[], out: unknown) => number = () => 0) => {
    const inner = present(p[name])
    p[name] = function (...args: unknown[]) {
      const start = performance.now()
      return inner.apply(fs.promises, args).then(out => {
        countFile(op, args[0], bytes(args, out), performance.now() - start)
        return out
      })
    }
  }
  later('writeFile', 'write', a => bytesOf(a[1]))
  const rename = present(p['rename'])
  p['rename'] = function (...args: unknown[]) {
    const start = performance.now()
    return rename.apply(fs.promises, args).then(out => {
      countFile('rename', args[0], 0, performance.now() - start)
      countFile('land', args[1], landed(args[1]), 0)
      return out
    })
  }
  later('rm', 'remove')
  later('readFile', 'read', (_a, out) => bytesOf(out))
  later('stat', 'stat')
  later('readdir', 'list')
  // The modules' named exports follow the object's.
  syncBuiltinESMExports()
}

function countSend(channel: string, args: unknown): void {
  let t = state.sends.get(channel)
  if (t === undefined) {
    t = { count: 0, bytes: 0 }
    state.sends.set(channel, t)
  }
  t.count += 1
  t.bytes += size(args)
}

/** A message to another process than a window's: the semantic index's worker. */
export function auditSend(channel: string, payload: unknown): void {
  if (scopes === null || paused) return
  countSend(channel, payload)
  busy(currentScope())
}

function patchIpc(app: App, ipcMain: IpcMain): void {
  const handle = ipcMain.handle.bind(ipcMain)
  ipcMain.handle = (channel: string, listener: (event: Electron.IpcMainInvokeEvent, ...args: unknown[]) => unknown) =>
    { handle(channel, (event, ...args: unknown[]) => {
      const start = performance.now()
      return settle(listener(event, ...args), value => {
        const t = tally(state.trips, channel, () => ({ count: 0, ms: 0, bytesIn: 0, bytesOut: 0 }), performance.now() - start)
        t.bytesIn += size(args)
        t.bytesOut += size(value)
      })
    }) }
  const on = ipcMain.on.bind(ipcMain)
  ipcMain.on = ((channel: string, listener: (event: Electron.IpcMainEvent, ...args: unknown[]) => void) =>
    on(channel, (event, ...args: unknown[]) => {
      const start = performance.now()
      listener(event, ...args)
      const t = tally(state.trips, channel, () => ({ count: 0, ms: 0, bytesIn: 0, bytesOut: 0 }), performance.now() - start)
      t.bytesIn += size(args)
      t.bytesOut += size(event.returnValue)
    })) as typeof ipcMain.on

  app.on('web-contents-created', (_event, contents) => {
    const send = contents.send.bind(contents)
    contents.send = (channel: string, ...args: unknown[]) => {
      countSend(channel, args)
      send(channel, ...args)
    }
  })
}

function take(): AuditMain {
  const out: AuditMain = {
    calls: Object.fromEntries(state.calls),
    trips: Object.fromEntries(state.trips),
    sql: [...state.sql.values()].map(t => {
      const { scans, whole } = scansOf(t)
      const { source: _source, args: _args, database: _database, ...counted } = t
      return { ...counted, ...(scans.length > 0 ? { scans } : {}), ...(whole.length > 0 ? { whole } : {}) }
    }),
    files: [...state.files.values()],
    git: Object.fromEntries(state.git),
    sends: Object.fromEntries(state.sends),
    scopes: Object.fromEntries(state.scopes),
    span: performance.now() - state.since,
    ...(held === null ? {} : { held: Math.round(held.max / 1e6) }),
  }
  state = fresh()
  held?.reset()
  return out
}

/**
 * Patch what the counters read, and hand a probe its handle. Runs first in
 * the main process, before the IPC is registered.
 */
/**
 * Why a probe's app ends or loses a window, in lines the harness keeps: a
 * quit, a signal, a window closing, its process gone. A window that closed
 * with no crash (E84's and E105's runs) then says which of them it was.
 */
function watchEnds(app: App): void {
  const say = (what: string): void => {
    console.warn(`[audit] ${what} (${String(Math.round(performance.now() / 1000))} s)`)
  }
  for (const event of ['before-quit', 'will-quit', 'window-all-closed'] as const) {
    app.on(event as 'before-quit', () => {
      say(event)
    })
  }
  for (const signal of ['SIGTERM', 'SIGHUP', 'SIGINT'] as const) {
    process.on(signal, () => {
      say(`signal ${signal}`)
      process.exit(128)
    })
  }
  app.on('browser-window-created', (_event, win) => {
    win.on('close', () => {
      say('a window is closing')
    })
    win.webContents.on('render-process-gone', (_gone, details) => {
      say(`the window's process is gone: ${details.reason} (${String(details.exitCode)})`)
    })
    win.webContents.on('unresponsive', () => {
      say('the window is unresponsive')
    })
  })
}

export function installAudit(electron: { app: App; ipcMain: IpcMain }): void {
  if (!AUDIT) return
  startLaunchProfile()
  patchSql()
  patchFiles()
  patchIpc(electron.app, electron.ipcMain)
  watchEnds(electron.app)
  held?.enable()
  ;(globalThis as unknown as { __alephAudit: unknown }).__alephAudit = {
    take,
    reset: () => {
      state = fresh()
      held?.reset()
    },
    /** How long nothing but the ticks has run, in ms. */
    quietFor: () => performance.now() - lastBusy,
    /** The launch's CPU profile, written to `path` (`ALEPH_AUDIT_PROFILE=1`). */
    launchProfile: writeLaunchProfile,
  }
  console.log('[audit] counting (ALEPH_AUDIT=1)')
}
