// The efficiency audit's probe (docs/plans/efficiency-audit.md, EA1).
//
// Opens a copy of a workspace folder in the PACKAGED app, hidden, with the
// counters on (`ALEPH_AUDIT=1`), and measures gestures: each one resets the
// counters in the main process and the window, runs, waits until both have
// been quiet for a moment (a save, a second after the last write, is part
// of its gesture), and takes them, with each process's CPU time over the
// same span, its memory at the end, and the felt time: from the input to
// the last change the window showed. The results go to
// `audit/results/<label>.json`, which `report.ts` reads.
//
// Never the workspace itself: the copy is a clone in a temporary folder, its
// app data beside it, and both go when the run ends.

import { constants, cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { HOME_FILE, joinFolder, namedByLayout } from '@aleph/org'
import { listWholeFolder, readOrgTexts } from '../electron/main/workspace-folder.js'
import { homedir, tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { _electron as electron, type CDPSession, type ElectronApplication, type Page } from 'playwright'
import { present, type AuditMain, type AuditRenderer } from '@aleph/shared'
import { quitApp } from '../test-support/quit-app.js'
import { modelIn } from './model.js'
import { BUNDLE_SCOPE, SERVICES_LINE, bundleWait, type BundleClock } from './bundle-clock.js'

/**
 * The packaged app: `AUDIT_APP`, or the one `pnpm package` builds. A build
 * kept apart (`electron-builder --config.directories.output=<dir>`) leaves
 * an Aleph in use alone.
 */
const APP = process.env['AUDIT_APP'] ?? resolve(import.meta.dirname, '../release/mac-arm64/Aleph.app/Contents/MacOS/Aleph')

/** How long both processes stay quiet before a gesture counts as done. */
export const QUIET_MS = 1500

/**
 * After a gesture that saved, the work a save sets off later: the phone's
 * snapshot once saves have paused for 10 s, the idle check and History's
 * commit after 30 s. A gesture that saved is followed by a wait this quiet,
 * measured as its own line, `<gesture>, after`, so the next gesture's
 * counts are its own.
 */
export const SETTLE_MS = 25_000
/** The scopes that mean a gesture saved: a write's save, or the phone's captures filed. */
const SAVES = ['org-save', 'captures']

/**
 * The span a gesture's window is held clear of History's bundle for
 * (`bundle-clock.ts`): its wait for quiet, two minutes at most, and its
 * `after`. Longer waits (a tag deleted) would hold the run for minutes at
 * each bundle; one that lands inside all the same is said in the run's output.
 */
const CLEAR_MS = 120_000 + SETTLE_MS + 15_000

/** Memory at a gesture's end, MB. */
export interface Memory {
  /** Each kind of process's resident memory. */
  resident: Record<string, number>
  /** The JS heap in use: the main process's and the window's. */
  heap: { main: number; window: number }
  /**
   * The JS heap held alive, read after a full collection: the main
   * process's and the window's (EA15c). The heap read without one moves by
   * a factor of three between gestures with the collector's timing. Left
   * out when the collection failed, and in runs from before EA15c.
   */
  live?: { main: number; window: number }
}

/** A function the window ran, by its own time over the gesture (`profile`). */
export interface Ran {
  fn: string
  /** Its file, line and column. */
  at: string
  ms: number
}

export interface Measured {
  gesture: string
  /** How long driving the gesture took, ms, before the wait for quiet. */
  acted: number
  /** From the gesture's start until the last work it caused, ms. The felt time is `window.felt`. */
  busy: number
  main: AuditMain
  window: AuditRenderer
  /** CPU time each kind of process spent over the span, ms. */
  cpu: Record<string, number>
  memory?: Memory
  /** What ran in the window, by function: a gesture measured with `profile`. */
  profile?: Ran[]
  /** The animations running at its end, with `profile`: what keeps the GPU process drawing. */
  animations?: Array<{ name: string; target: string; iterations: number | null }>
  /** The wait for quiet gave up. */
  timedOut?: boolean
  /** An open's path: `kept`, `recovered` or `rebuilt` (`last-open.json`). */
  path?: string
}

export interface Run {
  label: string
  source: string
  blocks: number
  started: string
  results: Measured[]
  /** The main process's own lines about opens, saves, reloads and History, as it printed them. */
  log: string[]
}

export interface Session {
  app: ElectronApplication
  page: Page
  /** The workspace copy's folder. */
  dir: string
  /** The one text a load of the workspace reads: its org files joined (EA12a). */
  text(): string
  /** The org file, its full path, that holds `id`'s heading. */
  fileOf(id: string): string
  run: Run
  /**
   * `settle` waits for the later work even when the gesture didn't save
   * itself (a reload from the file); `profile` takes the window's CPU
   * profile over the gesture, and the animations running at its end.
   */
  measure(gesture: string, act: () => Promise<void>, opts?: { quiet?: number; max?: number; settle?: boolean; profile?: boolean }): Promise<Measured>
  /** Quit and launch again, the index kept, as a user's relaunch does. */
  relaunch(): Promise<void>
  /**
   * Quit and launch again with `env` added to the app's environment, measuring
   * nothing: a gesture that needs the app set up otherwise (Cancel's slowed
   * slices) brackets itself with two of these.
   */
  restart(env?: Record<string, string>): Promise<void>
  /**
   * Wait, measuring nothing, until both processes have been quiet for
   * `SETTLE_MS`: a set-up that writes (a paste in a step's `prepare`) ends
   * with its save's later work, so none of it lands in the gesture after it.
   */
  quiet(): Promise<void>
  /**
   * A second computer opening the same folder for the first time, with its
   * own app data: its open, the join of the document included, measured as
   * `a second computer joins` (EA15). `env` adds to its environment;
   * `gesture` names its open; `measure` records the open and its later work
   * (the default), the open alone, or nothing, for a probe that meters what
   * follows the open itself (#1368).
   */
  joinPeer(opts?: { env?: Record<string, string>; gesture?: string; measure?: 'open and after' | 'open' | 'none' }): Promise<Peer>
  close(): Promise<void>
}

/** A second session on the session's folder, standing for another computer (EA15). */
export interface Peer {
  readonly app: ElectronApplication
  readonly page: Page
  /** Its counters from now on: what it takes of the first session's writes. */
  watch(): Promise<void>
  /** Waits until it has been quiet, and records what it did since `watch` as `gesture`. */
  took(gesture: string): Promise<Measured>
  close(): Promise<void>
}

/**
 * The workspace folder to copy: `AUDIT_WORKSPACE`, or `ALEPH_WORKSPACE`. Its
 * real path: the folder may be a link (iCloud Drive's), and a copy of the link
 * would be the workspace itself.
 */
export function sourceFolder(): string {
  const given = process.env['AUDIT_WORKSPACE'] ?? process.env['ALEPH_WORKSPACE']
  if (!given) throw new Error('name the workspace to copy: set AUDIT_WORKSPACE or ALEPH_WORKSPACE')
  return realpathSync(resolve(given.replace(/^~/, homedir())))
}

/** The main process's lines a run keeps. */
const LOGGED = /^\[(startup|org|history|snapshot|captures|audit|document|devices|role)\]/

/**
 * The longest an open may take before the probe gives up, and the longest it
 * waits for the semantic index's first build: `AUDIT_OPEN_MINUTES` and
 * `AUDIT_INDEX_MINUTES`, longer for a million blocks (EA15).
 */
const OPEN_MS = Number(process.env['AUDIT_OPEN_MINUTES'] ?? 10) * 60_000
const INDEX_MS = Number(process.env['AUDIT_INDEX_MINUTES'] ?? 30) * 60_000

/** `tag` names a second session's lines, and `env` adds to its environment (EA15). */
async function launch(userData: string, log: string[], tag = '', env: Record<string, string> = {}): Promise<{ app: ElectronApplication; page: Page; bundles: BundleClock }> {
  // A run that doesn't wait for the semantic index measures a build without its model (E108, `./model.ts`).
  const models = INDEX_MS === 0 && existsSync(APP) ? modelIn(APP) : null
  if (models !== null) throw new Error(`AUDIT_INDEX_MINUTES=0, and the build holds the model (${models}): move it out of the bundle, so search by meaning stays off`)
  const bundles: BundleClock = { from: Date.now(), to: Number.NaN }
  const app = await electron.launch({
    executablePath: APP,
    // The mock keychain: an unsigned test build asks the login keychain for Chromium's "Safe Storage" key at every start.
    args: [`--user-data-dir=${userData}`, '--use-mock-keychain'],
    // A Claude folder that doesn't exist, as every e2e launch gets: an audit never reads the real Claude Desktop settings.
    env: {
      ...process.env,
      ALEPH_BACKGROUND: '1',
      ALEPH_AUDIT: '1',
      ALEPH_CLAUDE_DESKTOP_DIR: join(tmpdir(), 'aleph-audit-no-claude-desktop'),
      ...env,
    } as Record<string, string>,
    timeout: OPEN_MS,
  })
  const now = () => `${new Date().toISOString().slice(11, 23)}${tag === '' ? '' : ` ${tag}`}`
  // The app's own lines are kept with the run, and printed as they come, so
  // a run that dies says where.
  const keep = (chunk: Buffer) => {
    for (const line of chunk.toString().split('\n')) {
      if (!LOGGED.test(line)) continue
      if (SERVICES_LINE.test(line)) {
        bundles.from = Date.now()
        bundles.to = bundles.from
      }
      log.push(`${now()} ${line}`)
      console.log(`${now()} ${line}`)
    }
  }
  app.process().stdout?.on('data', keep)
  app.process().stderr?.on('data', keep)
  app.process().on('exit', (code, signal) => { console.log(`${now()} [probe] the app exited (${String(code ?? signal)})`) })
  const page = await app.firstWindow({ timeout: OPEN_MS })
  page.on('crash', () => { console.log(`${now()} [probe] the window crashed`) })
  page.on('close', () => { console.log(`${now()} [probe] the window closed`) })
  await page.waitForSelector('.sidebar-item-label', { timeout: OPEN_MS })
  if (Number.isNaN(bundles.to)) bundles.to = Date.now()
  return { app, page, bundles }
}

/**
 * When the harness heard a line of the app's, from the time of day `launch`
 * stamps it with (UTC), in ms since the epoch; null for a line with no stamp.
 * A stamp later than now is yesterday's.
 */
export function stampOf(line: string): number | null {
  const hms = /^(\d\d:\d\d:\d\d\.\d{3}) /.exec(line)?.[1]
  if (hms === undefined) return null
  const now = Date.now()
  const at = Date.parse(`${new Date(now).toISOString().slice(0, 10)}T${hms}Z`)
  return at > now + 1000 ? at - 86_400_000 : at
}

type Cpu = Record<string, number>

/** Each kind of process's CPU time so far, ms, and its resident memory now, MB. */
export async function metricsNow(app: ElectronApplication): Promise<{ cpu: Cpu; resident: Record<string, number> }> {
  return app.evaluate(({ app: a }) => {
    const cpu: Record<string, number> = {}
    const resident: Record<string, number> = {}
    for (const m of a.getAppMetrics()) {
      const kind = m.type === 'Utility' ? `Utility:${m.name ?? m.serviceName ?? '?'}` : m.type
      const seconds = (m.cpu as { cumulativeCPUUsage?: number }).cumulativeCPUUsage ?? 0
      cpu[kind] = (cpu[kind] ?? 0) + seconds * 1000
      resident[kind] = (resident[kind] ?? 0) + m.memory.workingSetSize / 1024
    }
    return { cpu, resident }
  })
}

const cpuNow = async (app: ElectronApplication): Promise<Cpu> => (await metricsNow(app)).cpu

const mb = (n: number) => Math.round(n * 10) / 10

/** Memory at the end of a gesture: what each process holds, and the two JS heaps. */
async function memoryNow(app: ElectronApplication, cdp: CDPSession): Promise<Memory> {
  const [{ resident }, main, win] = await Promise.all([
    metricsNow(app),
    app.evaluate(() => process.memoryUsage().heapUsed),
    cdp.send('Runtime.getHeapUsage'),
  ])
  return {
    resident: Object.fromEntries(Object.entries(resident).map(([k, v]) => [k, mb(v)])),
    heap: { main: mb(main / 1_048_576), window: mb(win.usedSize / 1_048_576) },
  }
}

/**
 * Each process's heap held alive, MB, after a full collection (EA15c). The
 * main process turns on `gc` through `node:v8` and takes it from a new
 * context of `node:vm`; the window collects through CDP. Read once a
 * gesture's counters are taken, so the collection lands in no gesture.
 */
async function liveNow(app: ElectronApplication, cdp: CDPSession): Promise<{ main: number; window: number }> {
  const main = await app.evaluate(() => {
    process.getBuiltinModule('node:v8').setFlagsFromString('--expose-gc')
    const gc = process.getBuiltinModule('node:vm').runInNewContext('gc') as () => void
    gc()
    return process.memoryUsage().heapUsed
  })
  await cdp.send('HeapProfiler.collectGarbage')
  const win = await cdp.send('Runtime.getHeapUsage')
  return { main: mb(main / 1_048_576), window: mb(win.usedSize / 1_048_576) }
}

/** What `topSelf` reads of a CPU profile (CDP's `Profiler.Profile`). */
interface CpuProfile {
  nodes: Array<{ id: number; callFrame: { functionName: string; url: string; lineNumber: number; columnNumber: number } }>
  samples?: number[]
  timeDeltas?: number[]
}

/** The functions with the most time of their own in `profile`. */
function topSelf(profile: CpuProfile, n: number): Ran[] {
  const self = new Map<number, number>()
  const samples = profile.samples ?? []
  const deltas = profile.timeDeltas ?? []
  for (let i = 0; i < samples.length; i++) self.set(present(samples[i]), (self.get(present(samples[i])) ?? 0) + (deltas[i] ?? 0) / 1000)
  const byFn = new Map<string, Ran>()
  for (const node of profile.nodes) {
    const ms = self.get(node.id) ?? 0
    if (ms === 0) continue
    const f = node.callFrame
    const at = f.url === '' ? '' : `${f.url.replace(/^.*\//, '')}:${f.lineNumber + 1}:${f.columnNumber + 1}`
    const key = `${f.functionName}@${at}`
    const ran = byFn.get(key) ?? { fn: f.functionName || '(anonymous)', at, ms: 0 }
    ran.ms += ms
    byFn.set(key, ran)
  }
  return [...byFn.values()].sort((a, b) => b.ms - a.ms).slice(0, n).map(r => ({ ...r, ms: Math.round(r.ms) }))
}

/** The animations running in the window now, and what each moves. */
function runningAnimations(page: Page): Promise<NonNullable<Measured['animations']>> {
  return page.evaluate(() =>
    document.getAnimations().filter(a => a.playState === 'running').map(a => {
      const target = (a.effect as KeyframeEffect | null)?.target ?? null
      const iterations = a.effect?.getComputedTiming().iterations ?? null
      const kind = a as Partial<CSSAnimation & CSSTransition>
      return {
        name: kind.animationName ?? kind.transitionProperty ?? a.id,
        target: target === null ? '' : `${target.tagName.toLowerCase()}${[...target.classList].map(c => `.${c}`).join('')}`,
        iterations: iterations === Infinity ? null : iterations,
      }
    }),
  )
}

function cpuSpent(before: Cpu, after: Cpu): Cpu {
  const out: Cpu = {}
  for (const [kind, ms] of Object.entries(after)) out[kind] = Math.round(ms - (before[kind] ?? 0))
  return out
}

interface Handles {
  take(): unknown
  reset(): void
  quietFor(): number
}

const mainAudit = (app: ElectronApplication) => ({
  take: () => app.evaluate(() => (globalThis as unknown as { __alephAudit: Handles }).__alephAudit.take() as AuditMain),
  reset: () => app.evaluate(() => { (globalThis as unknown as { __alephAudit: Handles }).__alephAudit.reset() }),
  quietFor: () => app.evaluate(() => (globalThis as unknown as { __alephAudit: Handles }).__alephAudit.quietFor()),
})

const windowAudit = (page: Page) => ({
  take: () => page.evaluate(() => (window as unknown as { __alephAudit: Handles }).__alephAudit.take() as AuditRenderer),
  reset: () => page.evaluate(() => { (window as unknown as { __alephAudit: Handles }).__alephAudit.reset() }),
  quietFor: () => page.evaluate(() => (window as unknown as { __alephAudit: Handles }).__alephAudit.quietFor()),
})

/** One line a gesture, as it is measured. */
export function summary(m: Measured): string {
  const calls = Object.values(m.main.calls).reduce((n, c) => n + c.count, 0)
  const trips = Object.values(m.main.trips).reduce((n, c) => n + c.count, 0)
  const sql = m.main.sql.reduce((n, s) => n + s.count, 0)
  const sqlMs = m.main.sql.reduce((n, s) => n + s.ms, 0)
  const whole = m.main.sql.filter(s => (s.whole?.length ?? 0) > 0).reduce((n, s) => n + s.count, 0)
  const written = m.main.files.filter(f => f.op === 'write' || f.op === 'append')
  const bytes = written.reduce((n, f) => n + f.bytes, 0)
  const cpu = Object.entries(m.cpu)
    .filter(([, ms]) => ms > 0)
    .map(([k, ms]) => `${k.replace(/^Utility:/, '')} ${ms}`)
    .join(', ')
  const resident = Object.values(m.memory?.resident ?? {}).reduce((n, v) => n + v, 0)
  return (
    `${m.gesture}${m.path === undefined ? '' : ` (${m.path})`}: ${Math.round(m.window.felt)} ms felt, ${Math.round(m.busy)} ms busy` +
    (m.main.held === undefined ? '' : `, main held ${m.main.held} ms`) +
    (m.window.firstCommit === null
      ? '; '
      : ` (commits ${Math.round(m.window.firstCommit)} to ${Math.round(m.window.lastCommit ?? m.window.firstCommit)} ms` +
        (m.window.input === null ? '' : `, the first ${Math.round(m.window.firstCommit - m.window.input)} ms after its key`) +
        '); ') +
    `${calls} calls in ${trips} trips; ${sql} statements (${Math.round(sqlMs)} ms${whole > 0 ? `, ${whole} reading a large table whole` : ''}); ` +
    `${written.length} writes (${Math.round(bytes / 1024)} KB); ${m.window.commits.count} commits, ${m.window.commits.rendered} renders; ` +
    `${m.window.bumps['*'] ?? 0} global bumps; long tasks ${Math.round(m.window.longTasks.ms)} ms; cpu ms: ${cpu}; ` +
    `${Math.round(resident)} MB resident, heaps ${m.memory?.heap.main ?? '?'} and ${m.memory?.heap.window ?? '?'} MB` +
    (m.timedOut === true ? ' (gave up waiting for quiet)' : '')
  )
}

/** One running app, as the probe meters it: the first session's, or a second's on the same folder. */
interface Running {
  app: ElectronApplication
  page: Page
  cdp: CDPSession
  userData: string
  /** When its History timer started (`launch`). */
  bundles: BundleClock
}

/** The waits and measures of one running app, which a relaunch replaces (`now`). */
function meters(now: () => Running, run: Run) {
  /**
   * Wait until neither process has worked for `quiet` ms, counted from the
   * gesture's end at the earliest: work it sets off a moment later (a folder
   * watch firing) is still its own. `busy` runs from `since` to its last work.
   */
  const waitQuiet = async (quiet: number, max: number, since: number): Promise<{ busy: number; timedOut: boolean }> => {
    const acted = Date.now()
    const deadline = acted + max
    for (;;) {
      const { app, page } = now()
      const [m, w] = await Promise.all([mainAudit(app).quietFor(), windowAudit(page).quietFor()])
      const at = Date.now()
      const last = at - Math.min(m, w)
      if (at - Math.max(last, acted) >= quiet) return { busy: Math.max(0, last - since), timedOut: false }
      if (at > deadline) return { busy: at - since, timedOut: true }
      await new Promise(r => setTimeout(r, 100))
    }
  }

  /** Both processes' counters, CPU and memory now, recorded as `gesture`. */
  const record = async (gesture: string, extra: { acted: number; busy: number; timedOut: boolean; cpuBefore: Cpu; path?: string | undefined }): Promise<Measured> => {
    const { app, page, cdp } = now()
    const [main, win, cpu, memory] = await Promise.all([mainAudit(app).take(), windowAudit(page).take(), cpuNow(app), memoryNow(app, cdp)])
    try {
      memory.live = await liveNow(app, cdp)
    } catch (error) {
      console.log(`[probe] no live heaps: ${error instanceof Error ? error.message : String(error)}`)
    }
    const m: Measured = {
      gesture,
      acted: extra.acted,
      busy: extra.busy,
      main,
      window: win,
      cpu: cpuSpent(extra.cpuBefore, cpu),
      memory,
      ...(extra.path === undefined ? {} : { path: extra.path }),
      ...(extra.timedOut ? { timedOut: true } : {}),
    }
    run.results.push(m)
    console.log(summary(m))
    return m
  }

  /** The work a gesture set off for later, until it has been quiet for `SETTLE_MS`. */
  const settle = async (gesture: string, cpuBefore: Cpu): Promise<void> => {
    const start = Date.now()
    const { busy, timedOut } = await waitQuiet(SETTLE_MS, 300_000, start)
    sayBundle(await record(gesture, { acted: 0, busy, timedOut, cpuBefore }))
  }

  /**
   * Before a gesture's window opens: when History's next half-hourly bundle
   * could fall inside the next `ahead` ms, wait until it has run and both
   * processes are quiet again, so it lands in no gesture (backlog #1911).
   */
  const clearOfBundle = async (ahead: number, gesture: string): Promise<void> => {
    const at = Date.now()
    const until = bundleWait(now().bundles, at, ahead)
    if (until === null) return
    await new Promise(r => setTimeout(r, Math.max(0, until + 1000 - Date.now())))
    await waitQuiet(QUIET_MS * 2, 300_000, Date.now())
    console.log(`[probe] waited ${String(Math.round((Date.now() - at) / 1000))} s for History's half-hourly bundle before "${gesture}"`)
  }

  /** A line in the run's output when the bundle ran inside a gesture's window all the same. */
  const sayBundle = (m: Measured): void => {
    if (BUNDLE_SCOPE in m.main.scopes) console.log(`[probe] History's half-hourly bundle ran inside "${m.gesture}"`)
  }

  /** The semantic index's first build, which a workspace in use has behind it. */
  const indexed = async (): Promise<void> => {
    const deadline = Date.now() + INDEX_MS
    while (Date.now() < deadline) {
      const status = await invokeIn<{ indexed: number; total: number; indexing: boolean; error: string | null }>(now().page, 'semantic_status')
      if (status.error !== null || (status.total > 0 && status.indexed >= status.total && !status.indexing)) return
      await new Promise(r => setTimeout(r, 2000))
    }
    console.log(`[probe] gave up waiting for the semantic index after ${INDEX_MS / 60_000} minutes`)
  }

  /** How the last open went, as the app wrote it down. */
  const lastOpen = (): string | undefined => {
    const root = join(now().userData, 'workspaces')
    for (const key of readdirSync(root)) {
      try {
        return (JSON.parse(readFileSync(join(root, key, 'last-open.json'), 'utf8')) as { path: string }).path
      } catch {
        // Another folder.
      }
    }
    return undefined
  }

  /**
   * An open: everything since the process started, until quiet, its CPU
   * since the start too. Then what it set off, the semantic index's build
   * included, as `<gesture>, after`. `after` false records the open alone.
   */
  const measureOpen = async (gesture: string, since: number, after = true): Promise<void> => {
    const { busy, timedOut } = await waitQuiet(QUIET_MS * 2, OPEN_MS, since)
    await record(gesture, { acted: 0, busy, timedOut, cpuBefore: {}, path: lastOpen() })
    if (!after) return
    const cpu = await cpuNow(now().app)
    await indexed()
    await settle(`${gesture}, after`, cpu)
  }

  return { waitQuiet, record, settle, measureOpen, clearOfBundle, sayBundle }
}

/**
 * Copy `source` (a workspace folder), open it, and measure the open: the
 * index built from the file, History from the folder's bundle if it has one.
 * `measure: false` leaves the open unrecorded: the session comes back once its
 * window shows the workspace, for a probe that meters what follows the open
 * itself (#1368).
 */
export async function openSession(label: string, source = sourceFolder(), opts: { measure?: boolean } = {}): Promise<Session> {
  const root = mkdtempSync(join(tmpdir(), 'aleph-audit-'))
  // A session that never opens has no close to remove its copy (the
  // million's, 8.5 GB, stayed behind in EA15a): a failure before then
  // removes it here.
  const removeCopy = (error: unknown): never => {
    rmSync(root, { recursive: true, force: true })
    throw error
  }
  const dir = join(root, 'workspace')
  // Every link inside followed too: the copy holds files, never a way back to the workspace.
  try {
    cpSync(realpathSync(source), dir, { recursive: true, dereference: true, mode: constants.COPYFILE_FICLONE })
  } catch (error) {
    removeCopy(error)
  }
  if (!existsSync(join(dir, HOME_FILE))) removeCopy(new Error(`no ${HOME_FILE} in ${source}: not a workspace folder`))
  const files = () => readOrgTexts(dir, [...listWholeFolder(dir).keys()].filter(namedByLayout))
  const userData = join(root, 'userdata')
  mkdirSync(userData, { recursive: true })
  writeFileSync(join(userData, 'config.json'), JSON.stringify({ workspaceDir: dir }))

  const blocks = [...files().values()].reduce((n, text) => n + text.split('\n:ID: ').length - 1, 0)
  const run: Run = { label, source, blocks, started: new Date().toISOString(), results: [], log: [] }
  const started = Date.now()
  const first = await launch(userData, run.log).catch(removeCopy)
  const running: Running = { ...first, cdp: await first.page.context().newCDPSession(first.page), userData }
  const meter = meters(() => running, run)
  const peers: Peer[] = []

  const session: Session = {
    get app() {
      return running.app
    },
    get page() {
      return running.page
    },
    dir,
    text: () => joinFolder(files()).text,
    fileOf: (id: string) => {
      const found = [...files()].find(([, text]) => text.includes(`:ID: ${id}\n`))
      if (found === undefined) throw new Error(`no file holds ${id}`)
      return join(dir, found[0])
    },
    run,
    async measure(gesture, act, opts = {}) {
      await meter.clearOfBundle(CLEAR_MS, gesture)
      const { app, page, cdp } = running
      if (opts.profile === true) {
        await cdp.send('Profiler.enable')
        await cdp.send('Profiler.setSamplingInterval', { interval: 1000 })
        await cdp.send('Profiler.start')
      }
      await Promise.all([mainAudit(app).reset(), windowAudit(page).reset()])
      const before = await cpuNow(app)
      const start = Date.now()
      await act()
      const acted = Date.now() - start
      const { busy, timedOut } = await meter.waitQuiet(opts.quiet ?? QUIET_MS, opts.max ?? 60_000, start)
      const m = await meter.record(gesture, { acted, busy, timedOut, cpuBefore: before })
      meter.sayBundle(m)
      if (opts.profile === true) {
        const { profile } = (await cdp.send('Profiler.stop')) as unknown as { profile: CpuProfile }
        await cdp.send('Profiler.disable')
        m.profile = topSelf(profile, 15)
        m.animations = await runningAnimations(page)
      }
      if (opts.settle === true || SAVES.some(scope => scope in m.main.scopes)) await meter.settle(`${gesture}, after`, await cpuNow(app))
      return m
    },
    async restart(env = {}) {
      await quitApp(running.app)
      const next = await launch(userData, run.log, '', env)
      running.app = next.app
      running.page = next.page
      running.cdp = await next.page.context().newCDPSession(next.page)
      running.bundles = next.bundles
    },
    async quiet() {
      await meter.waitQuiet(SETTLE_MS, 300_000, Date.now())
    },
    async relaunch() {
      await quitApp(running.app)
      const relaunched = Date.now()
      const next = await launch(userData, run.log)
      running.app = next.app
      running.page = next.page
      running.cdp = await next.page.context().newCDPSession(next.page)
      running.bundles = next.bundles
      await meter.measureOpen('open, index kept', relaunched)
    },
    async joinPeer(opts: NonNullable<Parameters<Session['joinPeer']>[0]> = {}) {
      // Another computer: its own app data, the same folder (EA13; two
      // sessions on this Mac stand for two Macs, your answer of 2026-11-04).
      const peerData = join(root, `userdata-peer-${peers.length + 1}`)
      mkdirSync(peerData, { recursive: true })
      writeFileSync(join(peerData, 'config.json'), JSON.stringify({ workspaceDir: dir }))
      // One copy of Aleph a workspace holds its lock in the system's temp
      // folder (`workspace-lock.ts`); a temp folder of its own lifts it for
      // this session alone, as EA13d's live check did.
      const peerTmp = join(root, `tmp-peer-${peers.length + 1}`)
      mkdirSync(peerTmp, { recursive: true })
      const joined = Date.now()
      const opened = await launch(peerData, run.log, '[peer]', { TMPDIR: peerTmp, ...opts.env })
      const peer: Running = { ...opened, cdp: await opened.page.context().newCDPSession(opened.page), userData: peerData }
      const peerMeter = meters(() => peer, run)
      const measure = opts.measure ?? 'open and after'
      if (measure !== 'none') await peerMeter.measureOpen(opts.gesture ?? 'a second computer joins', joined, measure === 'open and after')
      let watched = 0
      let cpuBefore: Cpu = {}
      const handle: Peer = {
        get app() {
          return peer.app
        },
        get page() {
          return peer.page
        },
        async watch() {
          await Promise.all([mainAudit(peer.app).reset(), windowAudit(peer.page).reset()])
          cpuBefore = await cpuNow(peer.app)
          watched = Date.now()
        },
        async took(gesture) {
          const { busy, timedOut } = await peerMeter.waitQuiet(QUIET_MS * 2, OPEN_MS, watched)
          return peerMeter.record(gesture, { acted: 0, busy, timedOut, cpuBefore })
        },
        async close() {
          await quitApp(peer.app)
        },
      }
      peers.push(handle)
      return handle
    },
    async close() {
      for (const peer of peers) await peer.close()
      await quitApp(running.app)
      rmSync(root, { recursive: true, force: true })
    },
  }

  try {
    if (opts.measure !== false) await meter.measureOpen('open, index built', started)
  } catch (error) {
    await session.close()
    throw error
  }
  return session
}

/** A channel asked from the window, as the renderer asks it: a probe's set-up, and a read of what the app holds. */
export function invokeIn<R>(page: Page, channel: string, args: Record<string, unknown> = {}): Promise<R> {
  return page.evaluate(
    ([c, a]) => (window as unknown as { aleph: { invoke<T>(channel: string, args: unknown): Promise<T> } }).aleph.invoke<unknown>(c, a),
    [channel, args] as const,
  ) as Promise<R>
}

/** Write the run's results where `report.ts` reads them. */
export function saveRun(run: Run): string {
  const dir = resolve(import.meta.dirname, 'results')
  mkdirSync(dir, { recursive: true })
  const file = join(dir, `${run.label}.json`)
  writeFileSync(file, JSON.stringify(run, null, 1))
  return file
}
