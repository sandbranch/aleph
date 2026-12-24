// A workspace folder renamed or moved beside itself, followed (#1694,
// docs/plans/rename-the-folder.md, Your other computers): renamed in the
// Finder, or by a sync service carrying another computer's rename. Aleph
// looks for it in the folder it stood in, and nowhere else: at a launch
// (`workspace.ts`), and at each poll for two minutes once an open
// workspace's folder goes (`workspace-session.ts`). A folder there holding
// `home.org` and this computer's own device folder in `.aleph/devices/` is
// the workspace, since that id is one this computer made for this workspace
// alone (`document/device.ts`). With one such folder its pointers move there
// (`movePointers`) and it opens there. With none, or two, the window says
// Aleph can't find the workspace, as it did before.

import { existsSync, readdirSync, readlinkSync, renameSync, statSync } from 'node:fs'
import { basename, dirname, join, resolve } from 'node:path'
import { now } from '@aleph/shared'
import { loadConfig, saveConfig } from './config.js'
import { deviceIdIn } from './document/device.js'
import { DocumentFolder } from './document/folder.js'
import { canonicalPath, forgetRecent, pushRecent } from './recents.js'
import { holdsHome } from './workspace-folder.js'
import { noteWorkspace, pruneWorkspaceIndexes, workspaceIndexPath } from './workspace-index.js'

/** How long an open workspace's folder gone from its path is looked for before the window says Aleph can't find it: a sync service brings a renamed folder in pieces. */
export const GONE_LOOK_MS = 2 * 60_000

/** A workspace folder gone from its path, as Aleph knew it. */
export interface GoneFolder {
  /** The path it was opened from, as the config names it. */
  from: string
  /** Its real path while it stood there, which its index's key was made from (`workspace-index.ts`). */
  stood: string
  /** The index folder this computer keeps for it in app data. */
  index: string
}

/**
 * Where the folder at `path` stood by its real path, now that nothing is
 * there: its parent's real path and its own name; where `path` is a link left
 * pointing at nothing, its target's.
 */
function stoodAt(path: string): string {
  const abs = resolve(path)
  let at = abs
  try {
    at = resolve(dirname(abs), readlinkSync(abs))
  } catch {
    // why: a path that is no link stood where it is named.
  }
  return join(canonicalPath(dirname(at)), basename(at))
}

/** The workspace folder configured at `from` and gone, as a launch finds it. */
export function goneFrom(appDataDir: string, from: string): GoneFolder {
  const stood = stoodAt(from)
  return { from, stood, index: workspaceIndexPath(appDataDir, stood) }
}

/**
 * The folder beside where `gone` stood that holds it: the one folder in the
 * same parent holding `home.org`, or iCloud's placeholder of it, and this
 * computer's device folder for the workspace. Null with none, with no device
 * id to know it by, and with two: copies side by side are no workspace to
 * guess between.
 */
export function findMoved(gone: GoneFolder): string | null {
  const device = deviceIdIn(gone.index)
  if (device === null) return null
  const parent = dirname(gone.stood)
  let names: string[]
  try {
    names = readdirSync(parent, { withFileTypes: true })
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
  } catch {
    // why: a parent that won't list holds no folder to find, and the window says so once the look ends.
    return null
  }
  const found = names
    .map((name) => join(parent, name))
    .filter(
      (dir) => dir !== gone.stood && statSync(new DocumentFolder(dir, device).deviceDir, { throwIfNoEntry: false })?.isDirectory() === true && holdsHome(dir),
    )
  return found.length === 1 ? (found[0] ?? null) : null
}

/**
 * The workspace's pointers moved from where `gone` stood to `to`, where its
 * folder stands now. First its index folder in app data, whose key is a hash
 * of the path (`workspace-index.ts`): renamed to the new key with its note
 * written again, so the index, the vectors, the activity log, History's
 * repository and this computer's device id go with it, and nothing is built
 * again. What stood at the new key, an old workspace's History kept there, is
 * set aside under a name of its own first, never deleted. Then the configured
 * workspace and the recents. A stop between the two leaves the index at the
 * new key, where an open of the folder finds it.
 */
export function movePointers(appDataDir: string, gone: GoneFolder, to: string): void {
  const index = workspaceIndexPath(appDataDir, to)
  if (existsSync(gone.index) && gone.index !== index) {
    if (existsSync(index)) renameSync(index, `${index}-${String(now())}`)
    renameSync(gone.index, index)
    noteWorkspace(index, to)
  }
  const recents = pushRecent(forgetRecent(forgetRecent(loadConfig(appDataDir)?.recentWorkspaces ?? [], gone.from), gone.stood), to)
  saveConfig(appDataDir, { workspaceDir: to, recentWorkspaces: recents })
  pruneWorkspaceIndexes(appDataDir, recents)
}
