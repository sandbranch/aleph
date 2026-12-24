// Electron main process — application bootstrap.
//
// Port of the Rust `run()` in src-tauri/src/lib.rs: resolve the workspace,
// open its index caught up with its org file, with the debounced writer
// behind it (./workspace-session.ts), register IPC, and open the window.

// The app's clock, set before any module below reads the time (./clock-start.ts).
import './clock-start.js'
import { Connections } from './connections.js'
import { Places } from './places.js'
import { MapPieces, pieceOf, type FetchWeb } from './map/map-pieces.js'
import { openFreeMapBase } from './map/openfreemap.js'
import { startTileCuts } from './map/tile-cuts.js'
import { clockOffsetArg, MAP_SCHEME } from '@aleph/shared'
import { IS_MAC, QUITS_WITH_LAST_WINDOW, WINDOW_MATERIAL, claudeDesktopFolder, computerName, windowControls } from './platform.js'
import { app, BrowserWindow, ipcMain, nativeTheme, net, protocol, safeStorage, screen, session as electronSession, shell } from 'electron'
import { WORKSPACE_LEFT_OUT_CHANNEL, WORKSPACE_RELOADED_CHANNEL, WORKSPACE_UNREAD_CHANNEL } from './ipc/graph-changed.js'
import { existsSync, writeFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { registerIpc } from './ipc/index.js'
import { buildAppMenu } from './menu.js'
import { buildStamp } from './org-file-state.js'
import { locateGit } from './history/git.js'
import { resolveWorkspace, statusForDir } from './workspace.js'
import { loadConfig } from './config.js'
import { FOLDER_GRACE_MS, answeredWithin, folderAnswer } from './folder-answer.js'
import { renameOpenWorkspace } from './workspace-rename.js'
import { writeStartupError } from './startup-log.js'
import { startUpdates } from './update-ipc.js'
import { startIdentity, stopIdentity } from './identity-ipc.js'
import { startWritingMode } from './writing-mode.js'
import { resolveAssetPath } from './services/assets.js'
import { CARD_THUMBS_DIR, cardThumbFile } from './services/card-thumbs.js'
import { pathToFileURL } from 'node:url'
import {
  createWorkspaceSession,
  type LeftOutListener,
  type ReloadListener,
  type StartSearchRuns,
  type StartPlaces,
  type StartSnapshots,
  type StartSemanticIndex,
  type UnreadListener,
  type WorkspaceSession,
} from './workspace-session.js'
import { APP_MODEL } from '@aleph/embeddings'
import { startSemanticIndex } from './services/semantic-search.js'
import { startSearchRuns } from './services/search-runs.js'
import { startSaveBytes } from './save-bytes.js'
import { startSnapshotThread } from './org-sync/snapshot-builds.js'
import { placesThread } from './graph-places.js'
import type { StartRebuild } from './rebuild-behind.js'
import { startWorkspaceJobs, type WorkspaceJobs } from './workspace-jobs.js'
import { DEFAULT_WINDOW_SIZE, placeOnDisplays, readWindowState, writeWindowState } from './window-state.js'
import { preferenceStore, type PreferenceStore } from './preferences.js'
import { readWorkspaceSettings } from './workspace-settings.js'
import { watchAttention } from './activity-attention.js'
import { captureInFront, installQuickCapture, isCaptureWindow } from './capture-window.js'
import { workspaceIndexDir } from './workspace-index.js'
import { listenForUrls, openUrl, registerUrlScheme, urlInArgv, type UrlSchemeHost } from './url-scheme.js'
import { SNAPSHOT_QUIT_WAIT_MS } from './org-sync/snapshot.js'
import { installAudit } from './audit.js'
import { setAppPage } from './app-page.js'
import { guardWindows } from './window-guard.js'
import { watchPageEnds } from './page-ends.js'
import { appName, readBundleMeta, refusedChannelsData } from './channel.js'

// The efficiency audit's counters, before anything they count runs
// (`ALEPH_AUDIT=1`, ./audit.ts); nothing without the switch.
installAudit({ app, ipcMain })

// Must run before anything reads the app name, including the default menu and
// `app.getPath('userData')`. In a packaged build the name comes from the
// bundle; in development Electron falls back to its own, which is why the menu
// bar and the About box would otherwise say "Electron".
app.setName(appName(app.isPackaged, app.isPackaged ? readBundleMeta(app.getAppPath()) : null))
// Its version in macOS's About panel (2026-11-14): "Version 0.1.65 (1720 ·
// 151357f0)", read at build (scripts/aleph-version.mjs).
if (typeof __ALEPH_VERSION__ !== 'undefined') {
  app.setAboutPanelOptions({
    applicationName: app.getName(),
    applicationVersion: __ALEPH_VERSION__.version,
    version: `${__ALEPH_VERSION__.build} · ${__ALEPH_VERSION__.commit}`,
  })
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const RENDERER_DEV_URL = process.env['ELECTRON_RENDERER_URL']
const RENDERER_FILE = path.join(__dirname, '../renderer/index.html')
/** The plain page a window stops on when its page process keeps ending (./page-ends.ts). */
const STOPPED_FILE = path.join(__dirname, '../renderer/window-gone.html')

// Every window stays on Aleph's page, and every channel answers it alone (S1, ./app-page.ts).
setAppPage(RENDERER_DEV_URL ?? pathToFileURL(RENDERER_FILE).href)
guardWindows()

let session: WorkspaceSession | null = null

// A window whose page process ends loads its page again, and stops on a plain
// page when it ends three times in a minute (backlog #1822, ./page-ends.ts).
watchPageEnds({
  log: () => session?.getCtx()?.activity ?? null,
  stoppedPage: (hash) => {
    const page = RENDERER_DEV_URL === undefined ? pathToFileURL(STOPPED_FILE) : new URL('window-gone.html', RENDERER_DEV_URL)
    page.hash = hash
    return page.href
  },
})

// The renderer shows a workspace's attachments over `aleph-asset:` URLs
// (A1, docs/plans/attachments.md): the dev build loads over HTTP, so
// `file:` is out, and the handler below serves only the open workspace's
// `assets/`. Privileges must be claimed before the app is ready. pdf.js
// reads a PDF's bytes by fetch (MD1, docs/plans/media-figures.md), from the
// renderer's own origin: the scheme takes fetch and CORS, and the handler
// allows any origin, since it serves only the workspace's own files.
// The map asks every piece of its drawing by `aleph-map:` (docs/plans/map-section.md),
// from its worker by fetch: the main process answers from the built-in world,
// what it keeps, then the web on a yes, so the window reaches no web address.
protocol.registerSchemesAsPrivileged([
  { scheme: 'aleph-asset', privileges: { standard: true, secure: true, stream: true, supportFetchAPI: true, corsEnabled: true } },
  { scheme: MAP_SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true } },
])

/** The app's preferences, read once at bootstrap. */
let appPreferences: PreferenceStore | null = null
/** The connections you turn on (docs/plans/mcp-and-api.md). */
let connections: Connections | null = null
/** Where nodes are made, on this Mac (docs/plans/where-made.md). */
let places: Places | null = null
/** The workspace's large jobs' host (EA15b, part 8), stopped at quit. */
let workspaceJobs: WorkspaceJobs | null = null
/** The map's pieces (docs/plans/map-section.md), opened at the map's first ask. */
let mapPieces: MapPieces | null = null
let openMapPieces: (() => MapPieces | null) | null = null
/** The map's cutting thread, stopped at quit. */
let mapCuts: ReturnType<typeof startTileCuts> | null = null

/**
 * Open a workspace in place of the current one, and start the window over on
 * it: a workspace switch, and Rebuild Index. The window reloads after the
 * call that asked returns, so its answer still arrives.
 */
/** The app's windows, the quick-capture panel left out (W2). */
function appWindows(): Electron.BrowserWindow[] {
  return BrowserWindow.getAllWindows().filter((w) => !isCaptureWindow(w))
}

/** The focused window, when it is one of the app's; else the first of them. */
function frontWindow(): Electron.BrowserWindow | undefined {
  const focused = BrowserWindow.getFocusedWindow()
  return focused !== null && !isCaptureWindow(focused) ? focused : appWindows()[0]
}

function reopenWorkspace(open: (s: WorkspaceSession) => void): void {
  if (session === null) return
  open(session)
  startWindowsOver()
}

/** Every window starts over on the workspace open now, after the call that asked returns, so its answer still arrives. */
function startWindowsOver(): void {
  setImmediate(() => {
    for (const win of BrowserWindow.getAllWindows()) win.webContents.reload()
  })
}

// The sidebar is a translucent strip, and what shows through it is the
// desktop behind the window, blurred by macOS itself — CSS cannot reach
// outside the window to do that. It costs two window options: the native
// material, and a transparent background colour so the web layer is not an
// opaque sheet in front of it. Everything the renderer does NOT want to see
// through is painted opaque by `.app-layout::before` (see outliner.css).
//
// Both are macOS-only. `vibrancy` is a no-op elsewhere, but the transparent
// background is not: on a platform with no material behind it, it would make
// the window itself see-through.
const MATERIAL = WINDOW_MATERIAL

// Development affordance: run without ever showing the window.
//
//   ALEPH_BACKGROUND=1
//
// A session driven over CDP (Playwright, `_electron.launch`) needs the
// renderer, not a visible window. `show()` activates the app, and on macOS
// that takes the screen, the keyboard and the pointer away from whatever
// the user is doing — every probe run interrupts them. With this set the
// window stays hidden and input arrives through the debugger, which never
// needed OS focus in the first place.
//
// Background throttling comes off with it. A hidden page is one Chromium
// stops painting: `requestAnimationFrame` all but halts, and the animation
// clock is the thing a motion probe exists to measure. The cost is a window
// that keeps rendering while invisible, which is the point here and would
// be waste anywhere else — hence the flag rather than a default.
const BACKGROUND = process.env['ALEPH_BACKGROUND'] === '1'

/**
 * A window. The first is the one whose size and place are kept; another
 * (File › New Window, W1, docs/plans/tabs-and-windows.md) opens beside the
 * focused one, and keeps nothing.
 */
function createWindow(opts: { primary: boolean } = { primary: true }): BrowserWindow {
  // The size and place it had last time, when they still land on a display
  // (`window-state.ts`); the default size otherwise.
  const stateDir = app.getPath('userData')
  const saved = readWindowState(stateDir)
  const beside = opts.primary ? null : (frontWindow()?.getBounds() ?? null)
  const bounds =
    beside !== null
      ? { ...beside, x: beside.x + 32, y: beside.y + 32 }
      : saved
        ? placeOnDisplays(
            saved,
            screen.getAllDisplays().map((d) => d.workArea),
          )
        : null
  const controls = windowControls(process.platform, nativeTheme.shouldUseDarkColors)
  const win = new BrowserWindow({
    ...(bounds ?? DEFAULT_WINDOW_SIZE),
    show: false,
    // `hidden` keeps the macOS traffic lights; `frame: false` would remove
    // them. See decision D4. On Windows and Linux it leaves no controls at
    // all, so the overlay draws them (`windowControls`).
    titleBarStyle: 'hidden',
    ...(controls === null ? {} : { titleBarOverlay: controls }),
    // The lights are 14px, so y: 19 centres them 26px down — the centre line
    // of the renderer's titlebar row (`--titlebar-top` in outliner.css).
    // Finder's lights and toolbar buttons share one line at that height.
    trafficLightPosition: { x: 20, y: 19 },
    ...MATERIAL,
    webPreferences: WEB_PREFERENCES,
  })

  // The controls' symbols take the theme with the rest of the window: a
  // switch sets `themeSource` (`set_theme`), and the system's own change
  // reaches a window that follows it, both through `updated`.
  if (controls !== null) {
    const paintControls = () => {
      const next = windowControls(process.platform, nativeTheme.shouldUseDarkColors)
      if (next !== null && !win.isDestroyed()) win.setTitleBarOverlay(next)
    }
    nativeTheme.on('updated', paintControls)
    win.once('closed', () => nativeTheme.off('updated', paintControls))
  }

  if (opts.primary && bounds !== null && saved?.maximized === true) win.maximize()
  // Kept as the user leaves it: after a move or a resize ends, and on close.
  // The normal bounds, so a maximized window reopens maximized over the
  // size it restores to.
  const keepState = () => {
    if (!opts.primary || win.isDestroyed() || win.isFullScreen()) return
    writeWindowState(stateDir, { ...win.getNormalBounds(), maximized: win.isMaximized() })
  }
  win.on('moved', keepState)
  win.on('resized', keepState)
  win.on('close', keepState)

  if (!BACKGROUND)
    win.once('ready-to-show', () => {
      win.show()
    })

  // The window's focus and idle time, for the activity log.
  watchAttention(win, () => session?.getCtx()?.activity ?? null)

  // Development affordance: capture the window's own pixels to a file and
  // quit. Uses the renderer's compositor rather than a screen grab, so it
  // works with the display asleep or the machine locked, which is the only
  // way to review visual work on a headless session.
  //   ALEPH_SHOT=/path/out.png [ALEPH_SHOT_THEME=dark] [ALEPH_SHOT_DELAY=2500]
  const shotPath = process.env['ALEPH_SHOT']
  if (shotPath !== undefined && shotPath !== '') {
    const theme = process.env['ALEPH_SHOT_THEME']
    const delay = Number(process.env['ALEPH_SHOT_DELAY'] ?? 2500)
    win.webContents.once('did-finish-load', () => {
      setTimeout(() => {
        void (async () => {
          if (theme === 'dark' || theme === 'light') {
            await win.webContents.executeJavaScript(`document.documentElement.setAttribute('data-theme', ${JSON.stringify(theme)})`)
            await new Promise((r) => setTimeout(r, 250))
          }
          // Optional setup script, so a capture can land on a view with real
          // content rather than whatever the app opens on.
          const setup = process.env['ALEPH_SHOT_JS']
          if (setup !== undefined && setup !== '') {
            await win.webContents.executeJavaScript(setup)
            await new Promise((r) => setTimeout(r, Number(process.env['ALEPH_SHOT_SETTLE'] ?? 1200)))
          }
          const image = await win.webContents.capturePage()
          writeFileSync(shotPath, image.toPNG())
          // `app.exit` tears the process down mid-flight, and macOS reports
          // that as "Electron quit unexpectedly" — a crash dialog per capture,
          // which is alarming and indistinguishable from the app really
          // failing. Ask for a normal quit instead. The hard exit stays as a
          // backstop: on macOS closing the last window does NOT end the
          // process, so without one a capture run can sit there forever.
          win.destroy()
          app.quit()
          setTimeout(() => {
            app.exit(0)
          }, 3000)
        })()
      }, delay)
    })
  }

  // Another window loads at `#window`: it opens on Today and keeps no tabs,
  // as it keeps no size (`lib/kept-tabs.ts`, backlog #141).
  loadRenderer(win, opts.primary ? undefined : 'window')

  return win
}

/** Every window's: the one bridge, isolated and sandboxed. */
const WEB_PREFERENCES = {
  preload: path.join(__dirname, '../preload/index.cjs'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  backgroundThrottling: !BACKGROUND,
  // The app clock's offset, which the preload hands the window (./clock-start.ts).
  additionalArguments: [clockOffsetArg()],
}

/** The renderer, at `hash` when given: `capture` is the quick-capture window (W2), `window` a second window (W1). */
function loadRenderer(win: BrowserWindow, hash?: string): void {
  if (RENDERER_DEV_URL) void win.loadURL(hash === undefined ? RENDERER_DEV_URL : `${RENDERER_DEV_URL}#${hash}`)
  else void win.loadFile(RENDERER_FILE, hash === undefined ? {} : { hash })
}

/**
 * The index reloaded from a file changed outside Aleph (LR1,
 * docs/plans/live-reload.md): every window reads again what it shows, with
 * no reload of its own, and says so in a toast.
 */
const tellWindowsReloaded: ReloadListener = (reload) => {
  for (const win of BrowserWindow.getAllWindows()) win.webContents.send(WORKSPACE_RELOADED_CHANNEL, reload)
}

/**
 * Files in the folder the load leaves out (EA12a): every window that has
 * loaded says so in its toast. With none, the next window asks as it starts.
 */
const tellWindowsLeftOut: LeftOutListener = (files) => {
  let told = false
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.webContents.isLoading()) continue
    win.webContents.send(WORKSPACE_LEFT_OUT_CHANNEL, files)
    told = true
  }
  return told
}

/**
 * Files and folders the session couldn't read (#1362): every window that has
 * loaded says so in its toast. With none, the next window asks as it starts.
 */
const tellWindowsUnread: UnreadListener = (files) => {
  let told = false
  for (const win of BrowserWindow.getAllWindows()) {
    if (win.webContents.isLoading()) continue
    win.webContents.send(WORKSPACE_UNREAD_CHANNEL, files)
    told = true
  }
  return told
}

function bootstrap(): void {
  const appDataDir = app.getPath('userData')

  // Write crash detail next to the workspace config, matching the Rust panic
  // hook. Installed here rather than at process start so the path is known.
  const crashLogPath = path.join(appDataDir, 'crash.log')
  process.on('uncaughtException', (err) => {
    const msg = `[UNCAUGHT] ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`
    console.error(msg)
    try {
      writeFileSync(crashLogPath, msg)
    } catch {
      // why: nothing useful to do if even the crash log cannot be written.
    }
  })

  // The model ships in the app (extraResources); `pnpm dev` reads the copy
  // `scripts/fetch-model.mjs` put in build/models/.
  const modelDir = app.isPackaged ? path.join(process.resourcesPath, 'models', APP_MODEL.id) : path.join(app.getAppPath(), 'build', 'models', APP_MODEL.id)
  const startSemantic: StartSemanticIndex = (files) => {
    if (!existsSync(path.join(modelDir, APP_MODEL.onnxFile))) {
      console.warn(`[semantic] no model in ${modelDir}; search by meaning is off`)
      return null
    }
    return startSemanticIndex({
      workerPath: path.join(__dirname, 'semantic-worker.js'),
      modelDir,
      // The launch goes first: the first index of a workspace loads the model
      // and embeds for a few seconds on half the cores, so it waits for the
      // window to settle. A search before then starts it at once.
      startDelayMs: 10_000,
      ...files,
    })
  }
  // The git the history runs on ships in the app (extraResources); `pnpm
  // dev` reads dugite's download (docs/plans/history.md, "The git").
  const gitPath = locateGit([
    app.isPackaged ? path.join(process.resourcesPath, 'git', 'bin', 'git') : path.join(app.getAppPath(), 'node_modules', 'dugite', 'git', 'bin', 'git'),
  ])
  if (gitPath === null) console.warn('[history] no git in the app; no history is kept')
  // One store for the app's preferences, shared by the session and the IPC.
  const preferences = preferenceStore(appDataDir)
  appPreferences = preferences
  // The connections you turn on: the MCP and the local API (docs/plans/mcp-and-api.md).
  connections = new Connections({
    appDataDir,
    preferences,
    getCtx: () => session?.getCtx() ?? null,
    windows: () => BrowserWindow.getAllWindows(),
    exePath: app.getPath('exe'),
    scriptPath: app.isPackaged ? path.join(process.resourcesPath, 'aleph-mcp.cjs') : path.join(app.getAppPath(), 'resources', 'aleph-mcp.cjs'),
    claudeDesktopFolder: claudeDesktopFolder(),
    appName: app.getName(),
  })
  void connections.apply()
  // Aleph's own entry in Claude Desktop's settings, rewritten when the app or its token moved (docs/plans/claude-desktop-setup.md).
  connections.mendClaudeDesktop()
  // Where nodes are made, on this Mac (docs/plans/where-made.md).
  places = new Places(preferences)
  // The map's pieces (docs/plans/map-section.md): the built-in world ships in
  // the app (extraResources); `pnpm dev` reads the one `pnpm map:world` made.
  // What the web serves is kept in app data, never in the workspace folder.
  const fetchWeb: FetchWeb = async (url, headers) => {
    // Kept by the map's own store, so Chromium's cache keeps no second copy.
    const res = await net.fetch(url, { headers, cache: 'no-store' })
    return { status: res.status, body: res.ok ? Buffer.from(await res.arrayBuffer()) : null }
  }
  openMapPieces = () =>
    (mapPieces ??= new MapPieces({
      cut: (...args) => (mapCuts ??= startTileCuts(path.join(__dirname, 'map-cut-worker.js'))).cut(...args),
      // The web out of reach, or back: every window's map says so by its credit.
      onOffline: (offline) => {
        for (const win of BrowserWindow.getAllWindows()) win.webContents.send('aleph:map-offline', offline)
      },
      worldPath: app.isPackaged ? path.join(process.resourcesPath, 'map', 'world.db') : path.join(app.getAppPath(), 'build', 'map', 'world.db'),
      keptPath: path.join(appDataDir, 'map-pieces.db'),
      detail: () => preferences.get().map.detail,
      fetchWeb,
      base: openFreeMapBase(),
      userAgent: `Aleph/${__ALEPH_VERSION__.version}`,
    }))
  // The search thread's code sits beside the main process's (EA8).
  const startSearch: StartSearchRuns = (indexPath) => startSearchRuns({ workerPath: path.join(__dirname, 'search-worker.js'), indexPath })
  // And the workspace's large jobs, each in a process of its own (EA15b,
  // part 8), the rebuild behind the window (EA11) among them.
  const jobs = startWorkspaceJobs(path.join(__dirname, 'jobs-worker.js'))
  workspaceJobs = jobs
  const startRebuild: StartRebuild = (job) => jobs.run({ kind: 'rebuild', ...job })
  // And the phone's snapshot (EA12b).
  const startSnapshots: StartSnapshots = (indexPath, folder, db) =>
    startSnapshotThread({ workerPath: path.join(__dirname, 'snapshot-worker.js'), indexPath, folder, db, appDataDir })
  // And the Graph's places' texts (EA14d, part 5).
  const startPlaces: StartPlaces = (indexPath, db) => placesThread({ workerPath: path.join(__dirname, 'places-worker.js'), indexPath, db })
  const current = createWorkspaceSession(
    appDataDir,
    buildStamp(),
    startSemantic,
    tellWindowsReloaded,
    preferences,
    gitPath,
    startSearch,
    startRebuild,
    tellWindowsLeftOut,
    startSnapshots,
    (file) => shell.trashItem(file),
    startPlaces,
    jobs,
    // The opening state's progress and its landing reach every window (part 8a).
    (status) => {
      for (const win of BrowserWindow.getAllWindows()) win.webContents.send('aleph:workspace-status-changed', status)
      // A window that booted while the workspace opened, as one does after a
      // switch, read the defaults: at the landing it takes the folder's
      // settings, its colours and text, as any change of them reaches it.
      if (status.status === 'ready' && status.dir !== null) {
        try {
          const settings = readWorkspaceSettings(status.dir)
          for (const win of BrowserWindow.getAllWindows()) win.webContents.send('aleph:workspace-settings-changed', settings)
        } catch (err) {
          console.error('[settings] the opened workspace’s could not be read:', err)
        }
      }
    },
    // The save thread: a large save's bytes, made off this process (EA15b part 2d).
    () => startSaveBytes(path.join(__dirname, 'save-bytes-worker.js')),
    tellWindowsUnread,
    // The workspace followed its folder, renamed or moved beside itself (#1694): the windows start over on it, as after a switch.
    startWindowsOver,
  )
  session = current
  startUpdates(preferences)
  // The identity channels (docs/plans/n1-identity.md): answered as off unless the channel has identity (D19).
  startIdentity({
    dataDir: appDataDir,
    appName: app.getName(),
    env: process.env,
    safeStorage,
    // `safeStorage` says "not available" until the app is ready, and this runs before it.
    ready: app.whenReady(),
    windows: () => BrowserWindow.getAllWindows(),
    workspaceFolder: () => {
      const open = current.getStatus()
      return open.status === 'ready' ? open.dir : null
    },
    computerName,
  })
  startWritingMode()

  registerIpc({
    getCtx: () => current.getCtx(),
    appDataDir,
    refusedData: refusedChannelsData(app.getName(), app.getPath('appData')),
    preferences,
    getWorkspaceStatus: () => current.getStatus(),
    skipBaseWait: () => {
      current.skipBaseWait()
    },
    assetHold: () => current.assetHold(),
    takeLeftOut: () => current.takeLeftOut(),
    takeUnread: () => current.takeUnread(),
    getWorkspaceDir: () => current.getFolder(),
    getOrgPath: () => current.getOrgPath(),
    switchWorkspace: (dir: string) => {
      reopenWorkspace((s) => {
        s.open(statusForDir(dir))
      })
    },
    renameWorkspace: (name: string | null) => renameOpenWorkspace(current, appDataDir, startWindowsOver, name),
    newWindow: () => {
      createWindow({ primary: false })
    },
    reportWindowMiss: (text: string) => {
      current.reportWindowMiss(text)
    },
    connections,
    places,
    mapPieces: () => openMapPieces?.() ?? null,
  })
}

// A failure here leaves a window with no data and no explanation, so record
// it where it can be found. Electron's main-process stdout does not reach a
// terminal on macOS when launched from a bundle.
// A second launch with the same data directory brings the first one's window
// forward and goes. It must stop before bootstrap, whose first sync writes the
// org file.
const isFirstInstance = app.requestSingleInstanceLock()
if (!isFirstInstance) app.quit()

// aleph://id/<uuid> (./url-scheme.ts): the front window opens the node. A
// hidden window (ALEPH_BACKGROUND, the probes) stays hidden.
const urlSchemeHost: UrlSchemeHost = {
  frontWindow,
  reveal: (win) => {
    if (BACKGROUND) return
    if (win.isMinimized()) win.restore()
    win.show()
    win.focus()
  },
}
if (isFirstInstance) listenForUrls(urlSchemeHost)

app.on('second-instance', (_event, argv) => {
  // Windows and Linux pass a link as the second launch's argument.
  const url = urlInArgv(argv)
  if (url !== null) openUrl(url, urlSchemeHost)
  const win = appWindows()[0]
  if (win === undefined) return
  if (win.isMinimized()) win.restore()
  win.focus()
})

try {
  if (isFirstInstance) bootstrap()
} catch (err) {
  const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
  console.error('[bootstrap] failed:', detail)
  writeStartupError(app.getPath('userData'), detail)
}

void app.whenReady().then(async () => {
  if (!isFirstInstance) return
  // The packaged app answers aleph:// links (./url-scheme.ts).
  registerUrlScheme()
  // aleph-asset://workspace/assets/NAME → the open workspace's assets/.
  // `resolveAssetPath` is the gate: nothing outside that folder is served.
  // Handled here because a protocol handler can only be set once the app
  // is ready; the scheme's privileges were claimed above, before it.
  // aleph-asset://thumb/assets/NAME → a card's picture, small: its copy in
  // the app's cache, or the picture itself when small (./services/card-thumbs.ts).
  protocol.handle('aleph-asset', async (req) => {
    const dir = session?.getFolder() ?? null
    if (dir === null) return new Response(null, { status: 404 })
    const url = new URL(req.url)
    const relPath = decodeURIComponent(url.pathname).replace(/^\//, '')
    const thumb = url.host === 'thumb' ? cardThumbFile(path.join(app.getPath('userData'), CARD_THUMBS_DIR), dir, relPath) : undefined
    // A copy not yet drawn: the window draws one and asks again.
    if (thumb === 'wanted' || thumb === null) return new Response(null, { status: 404 })
    const file = thumb?.file ?? resolveAssetPath(dir, relPath)
    if (file === null || !existsSync(file)) return new Response(null, { status: 404 })
    // The request's headers go with it: audio and video seek by Range (MD1).
    const res = await net.fetch(pathToFileURL(file).toString(), { headers: req.headers })
    const headers = new Headers(res.headers)
    headers.set('Access-Control-Allow-Origin', '*')
    return new Response(res.body, { status: res.status, statusText: res.statusText, headers })
  })
  // aleph-map://tiles/{z}/{x}/{y}.pbf, …/fonts/…, …/sprites/… → the map's
  // pieces (docs/plans/map-section.md). Anything else is refused.
  protocol.handle(MAP_SCHEME, async (req) => {
    const key = pieceOf(req.url)
    const pieces = openMapPieces?.() ?? null
    if (key === null || pieces === null) return new Response(null, { status: 404 })
    const piece = await pieces.piece(key)
    if (piece === null) return new Response(null, { status: 404 })
    // A piece cut while the web was out of reach is asked again in a minute,
    // when MapLibre's copy of it expires, and the web's own may answer then.
    const headers: Record<string, string> = { 'Content-Type': piece.type, 'Access-Control-Allow-Origin': '*' }
    if (piece.coarse === true) headers['Cache-Control'] = 'max-age=60'
    return new Response(new Uint8Array(piece.data), { headers })
  })
  // A web embed's player (MD3, docs/plans/media-figures.md): YouTube's
  // refuses a frame whose page sends no referrer, as one loaded from a file
  // doesn't. Its requests carry the app's name in its place.
  electronSession.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['https://www.youtube-nocookie.com/*'] }, (details, callback) => {
    details.requestHeaders['Referer'] ??= 'https://aleph.local/'
    callback({ requestHeaders: details.requestHeaders })
  })
  buildAppMenu({
    rebuildIndex: () => {
      reopenWorkspace((s) => {
        s.open(s.getStatus(), { rebuild: true })
      })
    },
    openSettings: () => {
      const win = frontWindow()
      win?.webContents.send('aleph:open-settings')
    },
    // The Edit menu's own items (docs/plans/rows-on-the-clipboard.md). With
    // DevTools in front, they act there as the roles did.
    // Quick capture, while open, takes its own: its draft's text.
    selectAll: () => {
      const win = captureInFront() ?? frontWindow()
      if (win?.webContents.isDevToolsFocused()) win.webContents.devToolsWebContents?.selectAll()
      else win?.webContents.send('aleph:select-all')
    },
    newTab: () => {
      const win = frontWindow()
      win?.webContents.send('aleph:new-tab')
    },
    newWindow: () => {
      createWindow({ primary: false })
    },
    exportPage: (kind) => {
      frontWindow()?.webContents.send('aleph:export-page', kind)
    },
    writingMode: () => {
      frontWindow()?.webContents.send('aleph:writing-mode')
    },
    closeTab: () => {
      const win = BrowserWindow.getFocusedWindow()
      if (win === null) return
      if (win.webContents.isDevToolsFocused()) win.webContents.closeDevTools()
      else win.webContents.send('aleph:close-tab')
    },
    // Quick capture, while open, takes it as a paste: its draft holds no rows.
    pasteAsClones: () => {
      const win = captureInFront() ?? frontWindow()
      if (win?.webContents.isDevToolsFocused()) win.webContents.devToolsWebContents?.paste()
      else win?.webContents.send('aleph:paste-as-clones')
    },
  })
  // The workspace opens once the app is ready, so an edit made outside Aleph
  // can be asked about before the window shows (P2). The first launch after
  // P1 hands the index every workspace shared to the configured one
  // (./workspace-index.ts).
  // A folder that holds its first read keeps the window waiting no longer
  // than `FOLDER_GRACE_MS`: it shows, and the workspace opens in it once the
  // folder answers (#34).
  const resolve = () => resolveWorkspace(app.getPath('userData'), refusedChannelsData(app.getName(), app.getPath('appData')))
  const folder = loadConfig(app.getPath('userData'))?.workspaceDir ?? null
  const answer = folder === null ? Promise.resolve() : folderAnswer(folder)
  endWhileReading(answer)
  const held = !(await answeredWithin(answer, FOLDER_GRACE_MS))
  try {
    if (held && folder !== null) session?.openOnceAnswered(folder, answer, resolve)
    else session?.open(resolve())
  } catch (err) {
    const detail = err instanceof Error ? (err.stack ?? err.message) : String(err)
    console.error('[bootstrap] the workspace failed to open:', detail)
    writeStartupError(app.getPath('userData'), detail)
  }
  createWindow()
  // Quick capture (W2): the global key, and the window it opens.
  installQuickCapture({
    preferences: appPreferences,
    draftFile: () => {
      const open = session?.getStatus()
      if (open?.status !== 'ready' || open.path === null) return null
      return path.join(workspaceIndexDir(app.getPath('userData'), open.dir ?? path.dirname(open.path)), 'capture-draft.json')
    },
    windowOptions: { webPreferences: WEB_PREFERENCES },
    load: loadRenderer,
    background: BACKGROUND,
  })
  app.on('activate', () => {
    if (appWindows().length === 0) createWindow()
  })
})

// One last synchronous write before exit, so the final second of edits is not
// lost to the debounce; then the phone's snapshot runs its searches again for
// it, the app hidden and the quit held for them at most 2 s (M2); then the
// index closes and the file is let go. A second Cmd+Q waits for the first.
let quitHeld = false
let quitReady = false
app.on('before-quit', (event) => {
  if (quitReady) {
    stopIdentity()
    connections?.stop()
    session?.close()
    workspaceJobs?.stop()
    mapPieces?.close()
    mapCuts?.stop()
    return
  }
  event.preventDefault()
  if (quitHeld) return
  quitHeld = true
  // The Mac hides the app; elsewhere each window goes.
  if (IS_MAC) app.hide()
  else for (const win of BrowserWindow.getAllWindows()) win.hide()
  void (session?.quit(SNAPSHOT_QUIT_WAIT_MS) ?? Promise.resolve())
    .catch((err: unknown) => {
      console.error('[org] the quit could not close the workspace:', err)
    })
    .finally(() => {
      quitReady = true
      // On the event loop's next turn: a quit macOS asks for (Cmd+Q, the
      // Dock) calls this handler from native code, and with no snapshot due
      // the session's quit settles as the handler returns, inside Electron's
      // first quit. A quit asked there would be marked cancelled by the
      // first's prevented default once both return, and the windows would
      // close with the process left running.
      setImmediate(() => {
        app.quit()
      })
    })
})

/**
 * A quit while the folder still holds its first read (#34): Node waits for
 * the read before the process ends, so the app stayed running, with no
 * window. Past `before-quit` all is saved and closed, and it ends here.
 */
function endWhileReading(read: Promise<void>): void {
  const end = () => {
    process.kill(process.pid, 'SIGKILL')
  }
  app.on('quit', end)
  void read.then(() => app.off('quit', end))
}

app.on('window-all-closed', () => {
  if (QUITS_WITH_LAST_WINDOW) app.quit()
})
