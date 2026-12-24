// The update service (docs/plans/test-releases.md): checks the releases
// repository when Aleph opens and every six hours, downloads a newer build in
// the background, and says where it stands. The window draws a button once
// the download is ready; Settings › About draws the rest. It holds no
// electron-updater itself: `UpdaterPort` is the one seam, the real port in
// `./updater-port.ts` and a fake under test, so the states below are held
// without a network or a signed build.

import type { UpdateSettings, UpdateState } from '@aleph/shared'
import { now as clockNow } from '@aleph/shared/clock'

/** What the real updater tells the service, one handler for each thing it reports. */
export interface UpdaterHandlers {
  found(version: string): void
  none(): void
  progress(percent: number): void
  downloaded(version: string): void
  failed(error: unknown): void
}

/** The few things the service asks of the updater. */
export interface UpdaterPort {
  subscribe(handlers: UpdaterHandlers): void
  setAutoDownload(on: boolean): void
  check(): Promise<unknown>
  download(): Promise<unknown>
  /** Quits Aleph, installs the downloaded build and opens it. */
  install(): void
}

export interface UpdateServiceDeps {
  /** Null on a build that can't update itself (unpackaged, or driven by the e2e runs). */
  port: UpdaterPort | null
  settings: () => UpdateSettings
  saveSettings: (settings: UpdateSettings) => void
  /** Told each time the state changes; the windows are sent it. */
  changed: (state: UpdateState) => void
  now?: () => number
  /** Where the state starts, for the e2e runs' button (`ALEPH_UPDATE_STATE`). */
  initial?: UpdateState | undefined
}

export interface UpdateService {
  state(): UpdateState
  settings(): UpdateSettings
  /** The first check shortly after opening, then one every six hours. */
  start(): void
  stop(): void
  check(): void
  download(): void
  install(): void
  setAuto(on: boolean): void
}

/** After opening, before the first check: the window and the workspace come first. */
export const FIRST_CHECK_MS = 30_000
/** Between checks while Aleph stays open. */
export const CHECK_EVERY_MS = 6 * 60 * 60 * 1000

/** A failure in one line the About page can show. */
export function failureLine(error: unknown): string {
  const text = (error instanceof Error ? error.message : String(error)).split('\n')[0]?.trim() ?? ''
  return text === '' ? 'The update check failed.' : text.slice(0, 160)
}

export function createUpdateService(deps: UpdateServiceDeps): UpdateService {
  const now = deps.now ?? clockNow
  const { port } = deps
  let state: UpdateState = deps.initial ?? (port === null ? { phase: 'off' } : { phase: 'idle', checkedAt: null })
  let first: ReturnType<typeof setTimeout> | null = null
  let every: ReturnType<typeof setInterval> | null = null

  function set(next: UpdateState): void {
    if (JSON.stringify(next) === JSON.stringify(state)) return
    state = next
    deps.changed(state)
  }
  const fail = (error: unknown): void => {
    // A download that is ready stays ready: a later failed check changes nothing about it.
    if (state.phase !== 'ready') set({ phase: 'failed', reason: failureLine(error), checkedAt: now() })
  }

  function startDownload(version: string): void {
    set({ phase: 'downloading', version, percent: 0 })
    void port?.download().catch(fail)
  }

  port?.subscribe({
    found: (version) => {
      if (state.phase === 'ready') return
      if (deps.settings().auto) set({ phase: 'downloading', version, percent: 0 })
      else set({ phase: 'available', version })
    },
    none: () => {
      if (state.phase === 'checking') set({ phase: 'idle', checkedAt: now() })
    },
    progress: (percent) => {
      if (state.phase === 'downloading') set({ ...state, percent: Math.min(100, Math.max(0, Math.round(percent))) })
    },
    downloaded: (version) => {
      set({ phase: 'ready', version })
    },
    failed: fail,
  })
  port?.setAutoDownload(deps.settings().auto)

  return {
    state: () => state,
    settings: () => deps.settings(),
    start() {
      if (port === null || first !== null) return
      first = setTimeout(() => {
        this.check()
      }, FIRST_CHECK_MS)
      every = setInterval(() => {
        this.check()
      }, CHECK_EVERY_MS)
      first.unref()
      every.unref()
    },
    stop() {
      if (first !== null) clearTimeout(first)
      if (every !== null) clearInterval(every)
      first = null
      every = null
    },
    check() {
      if (port === null || state.phase === 'checking' || state.phase === 'downloading' || state.phase === 'ready' || state.phase === 'available') return
      set({ phase: 'checking' })
      void port.check().catch(fail)
    },
    download() {
      if (state.phase === 'available') startDownload(state.version)
    },
    install() {
      if (state.phase === 'ready') port?.install()
    },
    setAuto(on) {
      deps.saveSettings({ auto: on })
      port?.setAutoDownload(on)
      if (on && state.phase === 'available') startDownload(state.version)
    },
  }
}
