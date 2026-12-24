// Renaming a workspace renames its folder (#1694, docs/plans/rename-the-folder.md,
// part 2). A name typed in Settings moves the open workspace's folder to the
// name's form (`folderNameFor`), in the same parent, and everything that points
// at the folder follows through the moves a folder found beside itself takes
// (`movePointers`, `./workspace-moved.ts`): the index, the vectors, the
// activity log, History's repository and this computer's device id go to the
// new path's key whole, so nothing is built again.
//
// The steps, in the session's line (`ipc/index.ts`, `inTurn`):
//   1. Decide whether the folder moves. It stays, and the name alone is set,
//      when the name leaves nothing for a folder, the folder has that name
//      already, another folder holds it, the parent can't be written, or the
//      folder is a volume's root or a link.
//   2. Set the name, save, and close the session. The settings file in the
//      folder carries the name out with it. A save that fails stops the
//      rename here, the session still open: the folder keeps its name.
//   3. Write `moving: { from, to }` in `config.json`.
//   4. Rename the folder, then the index's folder, then the config's paths,
//      which end `moving`. A failure of the folder's rename opens the old path
//      again, and says why.
//   5. Open the workspace at the new path, with `movedFrom` set, so the window
//      moves its tabs and recent searches there once.
//
// A stop between 3 and 5 is finished at the next launch (`finishMove`):
// whichever of `from` and `to` holds `home.org` is the workspace.

import { accessSync, constants, lstatSync, renameSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { HOME_FILE } from '@aleph/org'
import { folderNameFor, type WorkspaceRenameResult, type WorkspaceRenameWhy, type WorkspaceStatus } from '@aleph/shared'
import { loadConfig, saveConfig, type WorkspaceConfig } from './config.js'
import { canonicalPath } from './recents.js'
import { holdsHome } from './workspace-folder.js'
import { workspaceIndexPath } from './workspace-index.js'
import type { WorkspaceSession } from './workspace-session.js'
import { updateWorkspaceSettings } from './workspace-settings.js'
import { movePointers, type GoneFolder } from './workspace-moved.js'

/** The points after which a test stops the move, as a crash would. */
export type RenameStep = 'closed' | 'moving' | 'folder' | 'pointers'

interface RenameDeps {
  appDataDir: string
  /** The open workspace's folder. */
  dir: string
  /** Sets the workspace's name in its settings, the session open. */
  setName: (name: string | null) => void
  /** Saves the session, and says whether the save succeeded. */
  save: () => boolean
  /** Closes the session. */
  close: () => void
  /** Opens the workspace `status` names in the session. */
  open: (status: WorkspaceStatus) => void
  /** Starts the windows over on the workspace open now. */
  restart: () => void
  /** Called after each step; a test throws from it to stop there. */
  afterStep?: (step: RenameStep) => void
}

/** Whether `a` and `b` are one folder, told by device and inode: a case-insensitive disk's `Notes` and `notes`. */
function sameFolder(a: string, b: string): boolean {
  const x = statSync(a, { throwIfNoEntry: false })
  const y = statSync(b, { throwIfNoEntry: false })
  return x !== undefined && x.dev === y?.dev && x.ino === y.ino
}

/**
 * Why the folder at `dir` stays where it is for the name `folder`, or null
 * when it moves to `to`. `same` is a folder that has the name already.
 */
function staysBecause(dir: string, to: string): WorkspaceRenameWhy | 'same' | null {
  if (basename(dir) === basename(to)) return 'same'
  const parent = dirname(dir)
  try {
    // A link is renamed as the link, which is no rename of the folder; a volume's root has no parent to rename in.
    if (lstatSync(dir).isSymbolicLink() || parent === dir || statSync(parent).dev !== statSync(dir).dev) return 'unmovable'
    accessSync(parent, constants.W_OK)
  } catch {
    // why: a parent that can't be read or written is the answer: the folder stays, and the row says why.
    return 'unwritable'
  }
  // A change of case alone is a rename: on a Mac the target "exists", and is this folder.
  if (statSync(to, { throwIfNoEntry: false }) !== undefined && !sameFolder(dir, to)) return 'taken'
  return null
}

/** What the system says about a refused move: its error code, else its message. */
function reasonOf(err: unknown): string {
  const code = (err as NodeJS.ErrnoException).code
  return typeof code === 'string' ? code : err instanceof Error ? err.message : String(err)
}

/** `moving` dropped from the config, the paths as they stand. */
function clearMoving(appDataDir: string): void {
  const cfg = loadConfig(appDataDir)
  if (cfg !== null) saveConfig(appDataDir, { workspaceDir: cfg.workspaceDir, recentWorkspaces: cfg.recentWorkspaces })
}

const readyAt = (dir: string, movedFrom?: string): WorkspaceStatus => ({
  path: join(dir, HOME_FILE),
  dir,
  status: 'ready',
  ...(movedFrom === undefined ? {} : { movedFrom }),
})

/**
 * The open workspace renamed `name`: its folder follows when it can. The name
 * is set either way. Null clears the name, and leaves the folder.
 */
function renameWorkspaceFolder(deps: RenameDeps, name: string | null): WorkspaceRenameResult {
  const { appDataDir, dir } = deps
  const folder = name === null ? null : folderNameFor(name)
  const to = folder === null ? null : join(dirname(dir), folder)
  const stays = name === null ? 'same' : to === null ? 'unnamable' : staysBecause(dir, to)
  if (stays !== null || to === null) {
    deps.setName(name)
    return stays === null || stays === 'same' ? { folder: 'kept' } : { folder: 'kept', why: stays }
  }

  deps.setName(name)
  // why: a last save that failed leaves an edit only the open session holds; the folder stays, so nothing is stranded.
  if (!deps.save()) return { folder: 'kept', why: 'unsaved' }
  deps.close()
  deps.afterStep?.('closed')
  const gone: GoneFolder = { from: dir, stood: canonicalPath(dir), index: workspaceIndexPath(appDataDir, dir) }
  const cfg = loadConfig(appDataDir)
  if (cfg !== null) saveConfig(appDataDir, { ...cfg, moving: { from: dir, to } })
  deps.afterStep?.('moving')

  try {
    renameSync(dir, to)
  } catch (err) {
    console.error(`[rename] the folder ${dir} could not be renamed to ${to}:`, err)
    clearMoving(appDataDir)
    deps.open(readyAt(dir))
    deps.restart()
    return { folder: 'kept', why: 'failed', detail: reasonOf(err) }
  }
  deps.afterStep?.('folder')

  try {
    movePointers(appDataDir, gone, to)
  } catch (err) {
    console.error(`[rename] the workspace's pointers could not move to ${to}, so the folder goes back:`, err)
    undo(appDataDir, gone, to)
    deps.open(readyAt(dir))
    deps.restart()
    return { folder: 'kept', why: 'failed', detail: reasonOf(err) }
  }
  deps.afterStep?.('pointers')

  deps.open(readyAt(to, dir))
  deps.restart()
  return { folder: 'renamed' }
}

/** A move that stopped at its pointers undone: the folder back where it was, and the index with it. */
function undo(appDataDir: string, gone: GoneFolder, to: string): void {
  try {
    const back: GoneFolder = { from: to, stood: canonicalPath(to), index: workspaceIndexPath(appDataDir, to) }
    renameSync(to, gone.from)
    movePointers(appDataDir, back, gone.from)
  } catch (err) {
    // why: the config still says `moving`, so the next launch finishes the move to wherever the folder is.
    console.error('[rename] the move could not be undone, so the next launch finishes it:', err)
  }
}

/**
 * A move a stop left half done (`moving` in the config), finished at a launch:
 * the workspace is the one of the two folders holding `home.org`. At `to`, its
 * pointers move there as a folder found beside itself does, and the status to
 * open is returned. At `from`, or at neither or both (nothing to guess
 * between), `moving` is dropped and the launch goes on as it would.
 */
export function finishMove(appDataDir: string, cfg: WorkspaceConfig): WorkspaceStatus | null {
  const moving = cfg.moving
  if (moving === undefined) return null
  if (holdsHome(moving.to) && !holdsHome(moving.from)) {
    const gone: GoneFolder = { from: moving.from, stood: canonicalPath(moving.from), index: workspaceIndexPath(appDataDir, moving.from) }
    try {
      movePointers(appDataDir, gone, moving.to)
      console.warn(`[workspace] a rename of ${moving.from} was left half done; the workspace is at ${moving.to}`)
      return readyAt(moving.to, moving.from)
    } catch (err) {
      console.error('[workspace] a rename left half done could not be finished:', err)
    }
  }
  clearMoving(appDataDir)
  return null
}

/**
 * `session`'s open workspace renamed `name`, as the window's field asks: its
 * name set, its folder following, and `restart` run once the windows must start
 * over. With no workspace open, nothing is renamed.
 */
export function renameOpenWorkspace(
  session: WorkspaceSession,
  appDataDir: string,
  restart: () => void,
  name: string | null,
  afterStep?: (step: RenameStep) => void,
): WorkspaceRenameResult {
  const dir = session.getStatus().dir
  if (dir === null) return { folder: 'kept' }
  return renameWorkspaceFolder(
    {
      appDataDir,
      dir,
      setName: (next) => {
        updateWorkspaceSettings(dir, () => ({ name: next }))
      },
      save: () => session.flushChecked(),
      close: () => {
        session.close()
      },
      open: (status) => {
        session.open(status)
      },
      restart,
      ...(afterStep === undefined ? {} : { afterStep }),
    },
    name,
  )
}
