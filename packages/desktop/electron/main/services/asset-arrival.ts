// A picture or attachment that iCloud keeps online only under a placeholder
// (#1900, macOS 13's `.<name>.icloud`): iCloud is asked for it, and the
// request for it waits until the file lands, so what asked shows it then.
// Nothing tells a window that `assets/` changed, so the answer to its own
// request is what does. The wait blocks nothing, reads no placeholder and
// writes nothing in the folder.

import { existsSync } from 'node:fs'
import { placeholderByCode } from '@aleph/shared'
import { IS_MAC } from '../platform.js'
import { askAway, placeholderAt } from '../workspace-folder.js'
import { resolveAssetPath } from './assets.js'
import { cardThumbFile } from './card-thumbs.js'

/** How often a request that waits for a file looks for it. */
const LOOK_MS = 500

/** The files being waited for, one wait each however many requests want it. */
const waits = new Map<string, Promise<boolean>>()

/** Resolves true once `file` is there, and false once neither it nor a placeholder has stood for two looks. */
function landed(file: string): Promise<boolean> {
  return new Promise((resolve) => {
    let bare = 0
    const look = (): void => {
      if (existsSync(file)) {
        resolve(true)
        return
      }
      // why: one look may fall between the placeholder's removal and the file's arrival.
      const code = placeholderAt(file)
      bare = code === null ? bare + 1 : 0
      // Asked again each minute it stays away, as an Org file is (`askAway` holds the pace).
      if (code !== null) askAway(file, code)
      if (bare === 2) resolve(false)
      else setTimeout(look, LOOK_MS)
    }
    setTimeout(look, LOOK_MS)
  })
}

/**
 * Whether `file` is there to read: at once when it is, or is simply missing;
 * when a placeholder Aleph can ask for stands in its place, once it lands.
 */
export function assetArrived(file: string): Promise<boolean> {
  if (existsSync(file)) return Promise.resolve(true)
  const code = IS_MAC ? placeholderAt(file) : null
  if (code === null || placeholderByCode(code)?.asks !== true) return Promise.resolve(false)
  let wait = waits.get(file)
  if (wait === undefined) {
    askAway(file, code)
    wait = landed(file).finally(() => waits.delete(file))
    waits.set(file, wait)
  }
  return wait
}

/**
 * The file that answers a request for the attachment at `relPath`, or with
 * `small` for a card's copy of it (./card-thumbs.ts). Null for a path outside
 * `assets/`, for no file there, and for a copy not yet drawn.
 */
export async function assetFileFor(cacheDir: string, workspaceDir: string, relPath: string, small: boolean): Promise<string | null> {
  const asked = resolveAssetPath(workspaceDir, relPath)
  if (asked === null || !(await assetArrived(asked))) return null
  if (!small) return resolveAssetPath(workspaceDir, relPath) // again: a file that has just landed may be a link out
  const thumb = cardThumbFile(cacheDir, workspaceDir, relPath)
  return thumb === 'wanted' || thumb === null ? null : thumb.file
}
