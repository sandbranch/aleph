// What differs by platform in the main process, in one place (the
// groundwork for ports, your answers of 2026-11-14): every check for the
// Mac reads from here, so a port to Windows or Linux finds in this file
// what it must supply, and what each platform does now. Electron builds
// for all three; what is the Mac's alone is its window material, its app
// that stays in the Dock, its computer name, its live appearance, its
// traffic lights and its background band. Nothing here touches Electron's
// window or app objects until called, so a worker can import it.

import { execFile, execFileSync, spawn } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { homedir, hostname } from 'node:os'
import { join } from 'node:path'

export const IS_MAC = process.platform === 'darwin'
export const IS_WINDOWS = process.platform === 'win32'

/** The system's pane that lets an app read its location (Settings › Places); null where there is none to open. */
export const LOCATION_SETTINGS_URL = IS_MAC
  ? 'x-apple.systempreferences:com.apple.preference.security?Privacy_LocationServices'
  : IS_WINDOWS
    ? 'ms-settings:privacy-location'
    : null

/**
 * The window's see-through material: the Mac's sidebar vibrancy behind a
 * transparent page. None elsewhere, where a transparent background would
 * make the window itself see-through.
 */
export const WINDOW_MATERIAL: { vibrancy?: 'sidebar'; backgroundColor?: string } = IS_MAC
  ? { vibrancy: 'sidebar', backgroundColor: '#00000000' }
  : {}

/**
 * The height of the window's controls where Aleph asks for them: the chrome
 * band's, `--chrome-band` in outliner.css (2 × 6 + 40), so their symbols sit
 * on the titlebar's line, 26px down, as the Mac's traffic lights do.
 */
export const WINDOW_CONTROLS_HEIGHT = 52

/**
 * The window's minimize, maximize and close buttons where the system draws
 * none over a hidden title bar: on Windows and Linux, Electron's overlay at
 * the top right, which the page keeps clear (`--window-controls-width`,
 * outliner.css). It paints no ground of its own, so the band shows through
 * as it does under the Mac's lights, and its symbols are the page's ink,
 * `--ink` at the default chrome hue (the hue's tint doesn't show at a
 * symbol's size). Null on the Mac, which keeps its traffic lights.
 */
export function windowControls(platform: NodeJS.Platform, dark: boolean): Electron.TitleBarOverlay | null {
  if (platform === 'darwin') return null
  return { color: '#00000000', symbolColor: dark ? '#e8e9f2' : '#15161e', height: WINDOW_CONTROLS_HEIGHT }
}

/** Whether closing the last window quits: everywhere but the Mac, where the app stays in the Dock. */
export const QUITS_WITH_LAST_WINDOW = !IS_MAC

const hostName = () => hostname().replace(/\.local$/u, '')

/** The computer's name: a Mac's as Sharing shows it, any other's its host's; null when a Mac's can't be read now. */
export function computerName(): string | null {
  if (!IS_MAC) return hostName()
  try {
    const name = execFileSync('/usr/sbin/scutil', ['--get', 'ComputerName'], { encoding: 'utf8', timeout: 2000 }).trim()
    return name === '' ? hostName() : name
  } catch {
    // why: not read now (a busy Mac's first open timed out on it, EA13d).
    return null
  }
}

/** The computer's host name, the fallback for its name. */
export { hostName }

/** The platform's own word for the computer you're on (EA13c, Platforms). */
export function thisComputerWord(): string {
  return IS_MAC ? 'This Mac' : IS_WINDOWS ? 'This PC' : 'This computer'
}

/**
 * The system's appearance where the app chose its own: the Mac says it
 * live, read through `read` (systemPreferences' AppleInterfaceStyle); null
 * elsewhere, where the caller keeps what it last heard.
 */
export function liveSystemScheme(read: () => string | undefined): 'light' | 'dark' | null {
  if (!IS_MAC) return null
  return read() === 'Dark' ? 'dark' : 'light'
}

/**
 * A worker's process put in, or out of, the Mac's background band
 * (`taskpolicy`), so its work yields to the window's; nothing elsewhere.
 */
export function backgroundBand(pid: number, inside: boolean, done: (error: string | null) => void): void {
  if (!IS_MAC) {
    done(null)
    return
  }
  execFile('/usr/sbin/taskpolicy', [inside ? '-b' : '-B', '-p', String(pid)], (err) => { done(err === null ? null : err.message) })
}

/**
 * Finder's own call for showing files selected, with every path given
 * (NSWorkspace's activateFileViewerSelectingURLs, which Electron's
 * showItemInFolder makes with one), reached through osascript's bridge.
 * `open -R` reveals each file in turn, and only the last stays selected
 * (your word of 2026-11-16).
 */
const SELECT_IN_FINDER = 'function run(paths) { ObjC.import("AppKit"); $.NSWorkspace.sharedWorkspace.activateFileViewerSelectingURLs($(paths.map(p => $.NSURL.fileURLWithPath(p)))) }'

/**
 * Shows files in the system's file manager, selected: Finder selects every
 * one (`SELECT_IN_FINDER`), so one Cmd+Backspace moves them all; elsewhere
 * the file manager opens on the first, selected (`showOne`, Electron's
 * `shell.showItemInFolder`), as Finder does wherever osascript fails. Clean
 * up's way out for the files the system kept Aleph from moving (2026-11-16),
 * to remove once R1 signs Aleph (docs/roadmap.md, R1).
 */
export function revealFiles(paths: readonly string[], showOne: (path: string) => void): void {
  const first = paths[0]
  if (first === undefined) return
  if (!IS_MAC) {
    showOne(first)
    return
  }
  execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', SELECT_IN_FINDER, ...paths], (error) => {
    if (error !== null) showOne(first)
  })
}

/** iCloud's call that downloads files it keeps online only (#1363, #1400), each `argv` entry, reached through osascript's bridge as Finder's is. */
const DOWNLOAD_FROM_ICLOUD =
  'function run(argv) { ObjC.import("Foundation"); const fm = $.NSFileManager.defaultManager; return argv.map(function (p) { return fm.startDownloadingUbiquitousItemAtURLError($.NSURL.fileURLWithPath(p), null) ? "asked" : "refused" }).join(" ") }'

/**
 * Asks iCloud to download each of `files`, in one request, which it keeps
 * online only: on macOS 13 a hidden `.<name>.icloud` stands in its place
 * until something asks (#1363, docs/plans/icloud-placeholders.md). It
 * returns at once; each file lands later, and the next listing finds it. A
 * folder outside iCloud refuses, which says nothing. Nothing elsewhere, and
 * nothing for no file.
 */
export function askCloudForFile(...files: string[]): void {
  if (!IS_MAC || files.length === 0) return
  execFile('/usr/bin/osascript', ['-l', 'JavaScript', '-e', DOWNLOAD_FROM_ICLOUD, ...files], (error) => {
    if (error !== null) console.warn(`[org] iCloud could not be asked for ${files.join(', ')}:`, error.message)
  })
}

/** The flag macOS sets on a file whose bytes a sync service keeps online only (`SF_DATALESS`, sys/stat.h). */
const SF_DATALESS = 0x40000000

/**
 * Whether a sync service keeps `file`'s bytes online only (#1399): macOS
 * 14's dataless file, which a read downloads, holding the reader meanwhile
 * (TN3150). Its flags are read by `/usr/bin/stat`, which downloads nothing.
 * False elsewhere, and when the call fails.
 */
export function isOnlineOnly(file: string): boolean {
  if (!IS_MAC) return false
  try {
    const flags = Number.parseInt(execFileSync('/usr/bin/stat', ['-f', '%Xf', file], { encoding: 'utf8', timeout: 2000 }).trim(), 16)
    return (flags & SF_DATALESS) !== 0
  } catch {
    // why: a file whose flags won't read is read as any file is, as before #1399.
    return false
  }
}

/** How long a read that downloads files runs before it is stopped: the two minutes a rebuild waits for iCloud. */
const DOWNLOAD_MAX_MS = 120_000
/** The files a read is downloading now, each read by one process at a time. */
const downloading = new Set<string>()

/**
 * Has each of `files`, whose bytes a sync service keeps online only,
 * downloaded (#1399): one `/bin/cat` reads them to nowhere in a process of
 * its own, which the system holds while each downloads (TN3150), and the
 * window's process goes on. It returns at once; the next listing finds each
 * file whole. A file already being read is left out, and a read stops after
 * `DOWNLOAD_MAX_MS`. Nothing elsewhere.
 */
export function downloadByReading(...files: string[]): void {
  if (!IS_MAC) return
  const fresh = files.filter((file) => !downloading.has(file))
  if (fresh.length === 0) return
  for (const file of fresh) downloading.add(file)
  const done = (): void => {
    for (const file of fresh) downloading.delete(file)
  }
  const child = spawn('/bin/cat', fresh, { stdio: 'ignore', timeout: DOWNLOAD_MAX_MS })
  child.once('error', (error) => {
    console.warn(`[org] ${fresh.join(', ')} could not be downloaded:`, error.message)
    done()
  })
  child.once('close', done)
  child.unref()
}

/**
 * The systems Aleph looks for Claude Desktop's settings on: the Mac, where
 * its path was checked. Windows joins once the paths `windowsClaudeFolder`
 * reads are checked on a Windows machine (docs/plans/claude-desktop-setup.md,
 * part 3); until then Settings shows no row for Claude Desktop there.
 */
const CLAUDE_DESKTOP_CHECKED: ReadonlySet<NodeJS.Platform> = new Set(['darwin'])

/**
 * Claude Desktop's settings folder on Windows: `%APPDATA%\Claude`, or the
 * Microsoft Store build's own copy under
 * `%LOCALAPPDATA%\Packages\Claude_<id>\LocalCache\Roaming\Claude` when
 * that one exists (a user's report, the plan's Sources). Null with neither
 * variable set.
 */
export function windowsClaudeFolder(env: NodeJS.ProcessEnv): string | null {
  const local = env['LOCALAPPDATA']
  if (local !== undefined && local !== '') {
    const packages = join(local, 'Packages')
    let names: string[] = []
    try {
      names = readdirSync(packages).filter((name) => name.startsWith('Claude_'))
    } catch {
      // why: no Packages folder, so no Store build; the roaming folder stands.
    }
    for (const name of names.sort()) {
      const store = join(packages, name, 'LocalCache', 'Roaming', 'Claude')
      if (existsSync(store)) return store
    }
  }
  const roaming = env['APPDATA']
  return roaming !== undefined && roaming !== '' ? join(roaming, 'Claude') : null
}

/**
 * Where Aleph looks for Claude Desktop's settings folder: on the Mac in
 * Application Support; on Windows the folder `windowsClaudeFolder` finds,
 * once checked there; nowhere on Linux, where Claude has no official build.
 * `ALEPH_CLAUDE_DESKTOP_DIR` stands in for it on every system, so a test
 * never meets the real one. Whether the folder exists is the caller's
 * check: none, and Settings shows no row for Claude Desktop.
 */
export function claudeDesktopFolder(platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env, home: string = homedir()): string | null {
  const standIn = env['ALEPH_CLAUDE_DESKTOP_DIR']
  if (standIn !== undefined && standIn !== '') return standIn
  if (!CLAUDE_DESKTOP_CHECKED.has(platform)) return null
  if (platform === 'win32') return windowsClaudeFolder(env)
  return join(home, 'Library', 'Application Support', 'Claude')
}
