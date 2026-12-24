// Workspace resolution and the commands that change it.
//
// A workspace is a folder Aleph manages (docs/plans/workspace-vault.md): its
// org files — the source of truth, `home.org` at its root and the files the
// layout names beside it (EA12a, docs/plans/ea12-the-folder-of-org-files.md)
// — plus whatever Aleph puts beside them (`assets/`, `.aleph/`). The folder
// is the unit the user places, moves, backs up and syncs; every path here
// speaks folders.

import { dialog, shell } from 'electron'
import type { WorkspaceStatus, RecentWorkspace } from '@aleph/shared'
import {
  existsSync,
  mkdirSync,
  statSync,
  writeFileSync,
} from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { HOME_FILE, splitText } from '@aleph/org'
import { loadConfig, saveConfig } from './config.js'
import { firstRunOrg } from './first-run.js'
import { canonicalPath, describeRecents, forgetRecent, pushRecent } from './recents.js'
import { AppError } from './services/context.js'
import { STARTUP_ERROR_LOG } from './startup-log.js'
import { holdsHome } from './workspace-folder.js'
import { finishMove } from './workspace-rename.js'
import { pruneWorkspaceIndexes } from './workspace-index.js'
import { findMoved, goneFrom, movePointers } from './workspace-moved.js'
import { homeTimeZone, seedWorkspaceSettings } from './workspace-settings.js'

export type { WorkspaceStatus } from '@aleph/shared'

/**
 * The status opening `dir` as a workspace would get: `ready` with its
 * `home.org`, or `missing` when the folder or the file is gone.
 */
export function statusForDir(dir: string): WorkspaceStatus {
  if (!existsSync(dir) || !statSync(dir).isDirectory() || !holdsHome(dir)) return { path: null, dir, status: 'missing' }
  return { path: join(dir, HOME_FILE), dir, status: 'ready' }
}

/**
 * Whether a channel whose data folder is in `refused` lists `dir`, as its
 * workspace or a recent one. The Aleph Server channel never opens such a
 * folder (./channel.ts, `refusedChannelsData`); the other channels pass an
 * empty list.
 */
function refusedWorkspace(dir: string, refused: readonly string[]): boolean {
  if (refused.length === 0) return false
  const target = canonicalPath(dir)
  return refused.some(data => {
    const cfg = loadConfig(data)
    return cfg !== null && [cfg.workspaceDir, ...cfg.recentWorkspaces].some(p => canonicalPath(p) === target)
  })
}

/**
 * Decide which workspace to open.
 *
 * `missing` is distinct from `not_configured` on purpose: a configured
 * folder that has been moved or is on an unmounted volume should say so,
 * rather than silently sending the user through first-run setup and risking
 * a new empty workspace over the top of their notes. A configured folder
 * renamed or moved beside itself is looked for there first, and opens where
 * it is found (#1694, `./workspace-moved.ts`). A configured folder another
 * channel lists, in a channel that refuses those (`refused`), opens as if
 * none were configured: the Welcome screen.
 */
export function resolveWorkspace(appDataDir: string, refused: readonly string[] = []): WorkspaceStatus {
  const cfg = loadConfig(appDataDir)
  if (cfg !== null && refusedWorkspace(cfg.workspaceDir, refused)) {
    console.warn(`[workspace] ${cfg.workspaceDir} is another channel's workspace, so this channel leaves it closed`)
    return { path: null, dir: null, status: 'not_configured' }
  }
  if (cfg === null) return { path: null, dir: null, status: 'not_configured' }
  // A rename of the folder a stop left half done is finished first (#1694, `./workspace-rename.ts`).
  const finished = finishMove(appDataDir, cfg)
  if (finished !== null) return finished
  const status = statusForDir(cfg.workspaceDir)
  if (status.status === 'ready') recordWorkspace(appDataDir, cfg.workspaceDir)
  if (status.status !== 'missing') return status
  const gone = goneFrom(appDataDir, cfg.workspaceDir)
  const to = findMoved(gone)
  if (to === null) return status
  console.warn(`[workspace] ${cfg.workspaceDir} is gone, and the workspace's folder is at ${to}: it opens there`)
  try {
    movePointers(appDataDir, gone, to)
  } catch (err) {
    console.error(`[workspace] the workspace's pointers could not move to ${to}, so the window says it can't find the workspace:`, err)
    return status
  }
  return { ...statusForDir(to), movedFrom: cfg.workspaceDir }
}

/**
 * No workspace has been set up on this Mac: `resolveWorkspace` says
 * `not_configured`, and the setup screen is the Welcome screen.
 */
function isFirstRun(appDataDir: string): boolean {
  return loadConfig(appDataDir) === null
}

/**
 * Make `dir` the configured workspace and put it at the front of the
 * recents. A workspace pushed off the end takes its index with it.
 */
function recordWorkspace(appDataDir: string, dir: string): void {
  const recents = pushRecent(loadConfig(appDataDir)?.recentWorkspaces ?? [], dir)
  saveConfig(appDataDir, { workspaceDir: dir, recentWorkspaces: recents })
  pruneWorkspaceIndexes(appDataDir, recents)
}

export function listRecentWorkspaces(appDataDir: string): RecentWorkspace[] {
  const cfg = loadConfig(appDataDir)
  if (cfg === null) return []
  return describeRecents(cfg.recentWorkspaces, cfg.workspaceDir, homedir())
}

/** Drop one entry from the recents. Never touches the folder itself. */
export function forgetRecentWorkspace(appDataDir: string, dir: string): void {
  const cfg = loadConfig(appDataDir)
  if (cfg === null) return
  if (canonicalPath(dir) === canonicalPath(cfg.workspaceDir)) {
    throw AppError.invalidInput('The open workspace stays on the list. To remove it, open another workspace first.')
  }
  const recents = forgetRecent(cfg.recentWorkspaces, dir)
  saveConfig(appDataDir, { ...cfg, recentWorkspaces: recents })
  pruneWorkspaceIndexes(appDataDir, recents)
}

/**
 * Show a recent workspace's folder in the system's file manager (Finder on
 * the Mac). Only a path on the recent list: the renderer names the folder,
 * and this is no general way to open paths.
 */
export function revealWorkspace(appDataDir: string, dir: string): void {
  const known = listRecentWorkspaces(appDataDir).some(w => canonicalPath(w.path) === canonicalPath(dir))
  if (!known) throw AppError.invalidInput('This workspace is no longer among your recent workspaces, so Aleph can’t show its folder.')
  shell.showItemInFolder(dir)
}

/**
 * Show the last failed launch's or open's log in the system's file manager
 * (EA15d: the failure card's `Show the log`). It names one file, in app data.
 */
export function revealStartupLog(appDataDir: string): void {
  const log = join(appDataDir, STARTUP_ERROR_LOG)
  if (!existsSync(log)) throw AppError.invalidInput('Aleph can’t find the log of what went wrong.')
  shell.showItemInFolder(log)
}

/**
 * A folder with no settings yet starts from those of the workspace open
 * now, `from` (docs/plans/v2-self-contained-workspace.md); with none open,
 * from the defaults. A folder the file can't be written in still opens.
 */
function startSettings(dir: string, from: string | null): void {
  if (from === null) return
  try {
    seedWorkspaceSettings(dir, from)
  } catch (err) {
    console.error(`[settings] ${dir} starts from the defaults:`, err)
  }
}

/**
 * Switch to the workspace folder at `dir`. `switchTo` opens it in place of
 * the current one, through the path a launch takes, and starts the window
 * over on it; each workspace keeps its own index, so a recent one opens as
 * it was left. `from` is the folder of the workspace open now, null with
 * none. `refused` names the data folders of the channels whose workspaces
 * this one never opens (./channel.ts).
 */
export function openWorkspaceDir(
  appDataDir: string,
  dir: string,
  switchTo: (dir: string) => void,
  from: string | null = null,
  refused: readonly string[] = [],
): void {
  if (!existsSync(dir)) {
    throw AppError.invalidInput(`Aleph can’t find the workspace at ${dir}. Find its folder, or create a new workspace.`)
  }
  if (!statSync(dir).isDirectory()) {
    throw AppError.invalidInput(
      `Aleph opens a workspace from its folder, and ${dir} is a file. Choose a workspace folder, or create a new workspace.`,
    )
  }
  if (!holdsHome(dir)) {
    throw AppError.invalidInput(
      `This folder holds no ${HOME_FILE}, so it isn’t an Aleph workspace. Choose a folder Aleph made, or create a new workspace.`,
    )
  }
  if (refusedWorkspace(dir, refused)) {
    throw AppError.invalidInput(
      'Aleph Server opens test workspaces only, and this is one of your workspaces in Aleph. Create a new workspace to test in.',
    )
  }
  startSettings(dir, from)
  recordWorkspace(appDataDir, dir)
  switchTo(dir)
}

/**
 * Create an empty workspace: the folder at `target`, with its `home.org`,
 * and the settings of the workspace open now, `from`, but its name and
 * emoji.
 */
export function createWorkspace(
  appDataDir: string,
  target: string,
  switchTo: (dir: string) => void,
  from: string | null = null,
): void {
  const parent = dirname(target)
  if (!existsSync(parent) || !statSync(parent).isDirectory()) {
    throw AppError.invalidInput(`There’s no folder at ${parent} to create the workspace in. Choose another folder for it.`)
  }
  const name = basename(target)
  if (name === '') throw AppError.invalidInput('A workspace needs a name. Type one, then choose Create.')
  if (name.startsWith('.')) {
    throw AppError.invalidInput(`“${name}” starts with a dot, which hides the folder. Choose another name.`)
  }
  // The macOS Save dialog offers to replace what exists. Refusing here is
  // what keeps "Replace" from emptying someone's notes.
  if (existsSync(target)) {
    throw AppError.invalidInput(
      `Something already exists at ${target}, and Aleph leaves it as it is. Choose another name for the new workspace.`,
    )
  }

  // The first workspace on this Mac, the one the Welcome screen makes, starts
  // with tips (`first-run.ts`), cut into the folder's files. Any other starts
  // with an empty `home.org`. Either way the open seeds the anchors and
  // writes every file whole.
  const content = isFirstRun(appDataDir) ? firstRunOrg() : ''
  mkdirSync(target)
  // Its settings first: its home zone cuts the Library's months
  // (docs/plans/home-time-zone.md).
  startSettings(target, from)
  for (const [path, text] of splitText(content, homeTimeZone(target))) {
    mkdirSync(dirname(join(target, path)), { recursive: true })
    writeFileSync(join(target, path), text, 'utf8')
  }
  recordWorkspace(appDataDir, target)
  switchTo(target)
}

/**
 * Open an http(s) URL in the OS browser.
 *
 * The scheme check is the whole point: without it this is an arbitrary-URL
 * opener reachable from block content, and `file://` or `javascript:` would
 * both be live.
 */
export async function openUrl(url: string): Promise<void> {
  const lower = url.trim().toLowerCase()
  if (!lower.startsWith('http://') && !lower.startsWith('https://')) {
    throw AppError.invalidInput(`open_url only opens http(s) URLs; got: ${url}`)
  }
  await shell.openExternal(url)
}

/** Native folder picker for an existing workspace. Returns null if cancelled. */
export async function pickExistingWorkspace(): Promise<string | null> {
  const result = await dialog.showOpenDialog({
    title: 'Open an Aleph workspace',
    buttonLabel: 'Open',
    properties: ['openDirectory'],
  })
  if (result.canceled || result.filePaths.length === 0) return null
  return result.filePaths[0] ?? null
}

/** Native Save dialog naming a new workspace folder. Returns null if cancelled. */
export async function pickNewWorkspaceFolder(): Promise<string | null> {
  const result = await dialog.showSaveDialog({
    title: 'Create a new Aleph workspace',
    message: 'Aleph creates a folder with this name to hold your notes and their attachments.',
    defaultPath: 'Notes',
    buttonLabel: 'Create',
    properties: ['createDirectory'],
  })
  if (result.canceled || !result.filePath) return null
  return result.filePath
}
