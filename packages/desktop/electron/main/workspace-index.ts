// Where each workspace keeps its index (P1,
// docs/plans/p1-index-outlives-launch.md).
//
//   <userData>/workspaces/<key>/index.db       the index
//   <userData>/workspaces/<key>/workspace.json the workspace folder, to trace a key
//   <userData>/workspaces/<key>/last-open.json how the last open went: kept, recovered or rebuilt
//   <userData>/workspaces/<key>/written/       what Aleph last wrote to each org file (EA12a)
//   <userData>/workspaces/<key>/org-write/     a save of several files on its way (EA12a)
//   <userData>/workspaces/<key>/vectors.db     semantic search's vectors, which no rebuild touches
//   <userData>/workspaces/<key>/history.git    every version of the org files (H1, docs/plans/history.md),
//                                              copied into the folder's `.aleph/history/`, a bundle a month (V2, EA12d)
//   <userData>/workspaces/<key>/capture-draft.json  quick capture's draft until it lands (docs/plans/capture-draft.md)
//
// `<key>` is the first 16 hex digits of the SHA-256 of the workspace
// folder's canonical path (docs/plans/workspace-vault.md), so one folder
// reached two ways is one key. Everything here is derived, machine-local, or
// a working copy of what the folder's `.aleph/` carries whole (the index's
// trash, positions and widths; History's repo, beside its bundle;
// docs/plans/v2-self-contained-workspace.md), which is why it lives in app
// data and never in the workspace folder: that folder syncs and backs up
// whole.

import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { canonicalPath } from './recents.js'
import { HISTORY_REPO } from './history/workspace-history.js'

const WORKSPACES_DIR = 'workspaces'
const WORKSPACE_NOTE = 'workspace.json'

export function workspaceKey(workspaceDir: string): string {
  return createHash('sha256').update(canonicalPath(workspaceDir)).digest('hex').slice(0, 16)
}

/** Where the workspace's index folder is, by its key; nothing is made. */
export function workspaceIndexPath(appDataDir: string, workspaceDir: string): string {
  return join(appDataDir, WORKSPACES_DIR, workspaceKey(workspaceDir))
}

/** The workspace's index folder, made if it is new. */
export function workspaceIndexDir(appDataDir: string, workspaceDir: string): string {
  const dir = workspaceIndexPath(appDataDir, workspaceDir)
  mkdirSync(dir, { recursive: true })
  if (!existsSync(join(dir, WORKSPACE_NOTE))) noteWorkspace(dir, workspaceDir)
  return dir
}

/** The note in the index folder `dir` naming the workspace folder it serves, `workspaceDir`, to trace a key. */
export function noteWorkspace(dir: string, workspaceDir: string): void {
  writeFileSync(join(dir, WORKSPACE_NOTE), `${JSON.stringify({ dir: canonicalPath(workspaceDir) }, null, 2)}\n`, 'utf8')
}

/**
 * Delete what every workspace but those of `keep`, the recent list, kept in
 * its folder. Its history stays, with `workspace.json` to say whose it is:
 * leaving the recents forgets the index, which a load rebuilds, and keeps
 * the versions, a spare copy of the folder's bundle (docs/plans/history.md,
 * "Survival").
 */
export function pruneWorkspaceIndexes(appDataDir: string, keep: readonly string[]): void {
  const root = join(appDataDir, WORKSPACES_DIR)
  if (!existsSync(root)) return
  const kept = new Set(keep.map(workspaceKey))
  for (const name of readdirSync(root)) {
    if (kept.has(name)) continue
    const folder = join(root, name)
    try {
      if (!existsSync(join(folder, HISTORY_REPO))) {
        rmSync(folder, { recursive: true, force: true })
        continue
      }
      for (const entry of readdirSync(folder)) {
        if (entry === HISTORY_REPO || entry === WORKSPACE_NOTE) continue
        rmSync(join(folder, entry), { recursive: true, force: true })
      }
    } catch (err) {
      console.error(`[workspace] failed to remove the index folder ${name}:`, err)
    }
  }
}
