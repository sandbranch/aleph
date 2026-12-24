// Attachments (A1, docs/plans/attachments.md): the bytes behind a block's
// `[[file:assets/…]]` link, written into `assets/` inside the workspace
// folder. Pure filesystem: the link itself is block text, stored and synced
// by the ordinary edit path, and nothing here touches SQLite. An edit never
// deletes bytes — cleanup is its own explicit command (A3).

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { basename, extname, join, normalize, sep } from 'node:path'
import type { Database } from 'better-sqlite3'
import type { AssetCleanupHold, TrashedAssets } from '@aleph/shared'
import { mustHoldHome } from '../workspace-folder.js'

const ASSETS_DIR = 'assets'

/** A name safe to write under `assets/`: its own basename, no separators,
 *  no leading dot, nothing a path could travel on — and no square
 *  brackets, which would end the `[[file:…]]` link that names the file. */
function safeName(name: string): string {
  const base = basename(normalize(name))
    .replace(/[\u0000-\u001f]/g, '')
    .replace(/\[/g, '(')
    .replace(/\]/g, ')')
    .trim()
  if (base === '' || base === '.' || base === '..' || base.startsWith('.')) {
    return `file${extname(base) || ''}`
  }
  return base
}

/** `name-2.ext`, `name-3.ext`… until the name is free. Nothing is overwritten. */
function freeName(dir: string, name: string): string {
  if (!existsSync(join(dir, name))) return name
  const ext = extname(name)
  const stem = name.slice(0, name.length - ext.length)
  for (let n = 2; ; n++) {
    const candidate = `${stem}-${n}${ext}`
    if (!existsSync(join(dir, candidate))) return candidate
  }
}

export interface SavedAsset {
  /** The path the org link carries, relative to the org file: `assets/NAME`. */
  relPath: string
  fileName: string
}

/**
 * Write `bytes` into the workspace folder's `assets/`, creating the folder
 * on first use. Collisions suffix; the returned `relPath` is what the
 * block's `[[file:…]]` link names. Refused where the workspace folder no
 * longer holds `home.org`, which no write makes again (#1694).
 */
export function saveAsset(workspaceDir: string, suggestedName: string, bytes: Uint8Array): SavedAsset {
  mustHoldHome(workspaceDir)
  const dir = join(workspaceDir, ASSETS_DIR)
  mkdirSync(dir, { recursive: true })
  const fileName = freeName(dir, safeName(suggestedName))
  writeFileSync(join(dir, fileName), bytes)
  return { relPath: `${ASSETS_DIR}/${fileName}`, fileName }
}

/**
 * Copy the file at `sourcePath` into the workspace's `assets/`, keeping its
 * name (collisions suffix). The source is never touched (A2, a pick or a
 * drop of a path the OS hands the main process).
 */
export function copyAssetIntoWorkspace(workspaceDir: string, sourcePath: string): SavedAsset {
  return saveAsset(workspaceDir, basename(sourcePath), readFileSync(sourcePath))
}

/**
 * Rename an attachment's file (A2: double-click the chip, or the row
 * menu). The typed name is made safe the way a save is, keeps the old
 * extension when the new name has none, and takes a collision suffix;
 * the caller rewrites the links and carries the widths to the new path.
 */
export function renameAsset(workspaceDir: string, relPath: string, newName: string): SavedAsset {
  const dir = join(workspaceDir, ASSETS_DIR)
  const from = resolveAssetPath(workspaceDir, relPath)
  if (from === null || !existsSync(from)) throw new Error(`Not an attachment: ${relPath}`)
  let name = safeName(newName)
  if (extname(name) === '' && extname(from) !== '') name = `${name}${extname(from)}`
  if (name === basename(from)) return { relPath, fileName: name }
  const fileName = freeName(dir, name)
  renameSync(from, join(dir, fileName))
  return { relPath: `${ASSETS_DIR}/${fileName}`, fileName }
}

/**
 * The absolute file a request for `relPath` may read, or null when the path
 * steps outside the workspace's `assets/`. The one gate between the
 * renderer's `aleph-asset:` URLs and the disk.
 */
export function resolveAssetPath(workspaceDir: string, relPath: string): string | null {
  const assetsDir = join(workspaceDir, ASSETS_DIR)
  const resolved = normalize(join(workspaceDir, relPath))
  if (!resolved.startsWith(assetsDir + sep)) return null
  // A link inside assets/ may lead out of it (S7): an existing file counts by
  // where it really is. A path with no file yet keeps its letters' answer.
  try {
    if (!realpathSync(resolved).startsWith(realpathSync(assetsDir) + sep)) return null
  } catch {
    // why: no file there yet, so there is no link to follow
    return resolved
  }
  return resolved
}

/** A path as the Mac's disk finds it: either Unicode form, either case
 *  (backlog #1353). On a disk that tells them apart, a file one of them
 *  names is kept with the others: the cleanup errs on keeping. */
function foundAs(path: string): string {
  return path.normalize('NFC').toLowerCase()
}

/** Every `assets/…` path the workspace names, as the disk finds it: block
 *  content and property values both carry `[[file:…]]` links (a value may be
 *  a literal line), a clipping names its PDF by `:NOTER_DOCUMENT:`
 *  alone, so a PDF whose row is gone is still its clippings' (TASKS.md,
 *  2026-10-18), and a node names its cover by `:COVER:`. */
function usedAssetPaths(db: Database): Set<string> {
  // Every file a block's text or a value's links, by the links table (EA5).
  const named = db.prepare("SELECT DISTINCT target FROM block_links WHERE kind = 'file'").pluck().all() as string[]
  const clipped = db.prepare('SELECT DISTINCT clip_document FROM blocks WHERE clip_document IS NOT NULL').pluck().all() as string[]
  // A node's cover names its picture in its drawer alone (docs/plans/page-icons-and-covers.md).
  const covers = db.prepare('SELECT DISTINCT cover FROM blocks WHERE cover IS NOT NULL').pluck().all() as string[]
  return new Set([...named, ...clipped, ...covers].map(foundAs))
}

export interface AssetStorageStats {
  /** Every file in assets/, with its bytes. */
  files: number
  bytes: number
  /** The ones no block names: the cleanup command's list. */
  unused: Array<{ name: string; bytes: number }>
  /** Set when this computer may not tell what is unused, so `unused` is empty (backlog #1353). */
  held: AssetCleanupHold | null
}

/** What assets/ holds and which of it nothing names (A3, the Storage
 *  section's numbers). An absent assets/ is zero of everything. The index
 *  names a file only once this computer has taken the log that does, so
 *  `held` (the session's `assetHold`) says it may not tell: nothing is
 *  listed unused then (backlog #1353). */
export function assetStorageStats(workspaceDir: string, db: Database, held: AssetCleanupHold | null = null): AssetStorageStats {
  const dir = join(workspaceDir, ASSETS_DIR)
  if (!existsSync(dir)) return { files: 0, bytes: 0, unused: [], held }
  const used = held === null ? usedAssetPaths(db) : new Set<string>()
  let files = 0
  let bytes = 0
  const unused: Array<{ name: string; bytes: number }> = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isFile()) continue
    const size = statSync(join(dir, entry.name)).size
    files += 1
    bytes += size
    if (held === null && !used.has(foundAs(`${ASSETS_DIR}/${entry.name}`))) unused.push({ name: entry.name, bytes: size })
  }
  unused.sort((a, b) => a.name.localeCompare(b.name))
  return { files, bytes, unused, held }
}

/**
 * Moves the chosen unused attachments to the OS trash. `chosen` is the names
 * the person left ticked; the unused list is recomputed at action time, so a
 * name that became used meanwhile stays, and a name that is not unused (or
 * not in the folder) is ignored: a stale list from the renderer is never
 * trusted. It says what went
 * and what the OS refused, with its reason. Each file is tried: a refusal
 * stopped the run at that file, the rest untried, and its error reached the
 * window, which counted nothing again and kept the number it showed
 * (your Inbox, 2026-11-16: 26 unused before and after; 18 had gone).
 * `trash` is the OS's (Electron's `shell.trashItem`), a parameter for tests.
 * With `held` set it trashes nothing and returns it (backlog #1353).
 */
export async function trashUnusedAssets(
  workspaceDir: string,
  db: Database,
  trash: (path: string) => Promise<void>,
  chosen: readonly string[],
  held: AssetCleanupHold | null = null,
): Promise<TrashedAssets> {
  if (held !== null) return { moved: 0, failed: [], held }
  let moved = 0
  const failed: TrashedAssets['failed'] = []
  const ticked = new Set(chosen)
  for (const { name } of assetStorageStats(workspaceDir, db, null).unused) {
    if (!ticked.has(name)) continue
    try {
      await trash(join(workspaceDir, ASSETS_DIR, name))
      moved += 1
    } catch (err) {
      // why: each file not moved is returned in `failed`, with its reason, for the window to list.
      failed.push({ name, relPath: `${ASSETS_DIR}/${name}`, reason: err instanceof Error ? err.message : String(err) })
    }
  }
  return { moved, failed, held: null }
}
