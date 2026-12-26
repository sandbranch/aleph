// Attachments (A1, docs/plans/attachments.md): a file pasted, dropped or
// picked into a block. The bytes live in `assets/` inside the workspace
// folder; the block's text carries a standard Org link to them,
// `[[file:assets/NAME][LABEL]]`, relative to the org file so the folder
// moves whole and Emacs can follow it.

import { escapeOrgLabel } from '../org-label.js'
import { nowDate } from '../clock.js'

/** What saving an attachment's bytes returns. */
export interface SavedAsset {
  /** The path the org link carries, relative to the org file: `assets/NAME`. */
  relPath: string
  fileName: string
}

/**
 * A file node: a block whose whole text is one `[[file:…]]` link, an image
 * row or a file row. A mention of it draws as its chip, and hoisting it
 * opens its page (docs/plans/clones-pills-links.md).
 */
export interface FileNode {
  id: string
  path: string
  label: string
}

/** A block's text after a rename moved the links in it. */
export interface RelinkedText {
  id: string
  content: string
}

/**
 * What renaming an attachment returns: its new path and name, and every
 * block text whose links followed (docs/plans/clones-pills-links.md).
 */
export interface RenamedAsset extends SavedAsset {
  touched: RelinkedText[]
}

/** `[[file:assets/NAME][LABEL]]`, the label escaped as Org writes it. */
export function formatOrgFileLink(relPath: string, label: string): string {
  return `[[file:${relPath}][${escapeOrgLabel(label)}]]`
}

/**
 * A pasted file's name: its moment, to the second, plus the type's
 * extension. A drop or a pick keeps the source's own name instead
 * (decided 2026-10-02, docs/plans/attachments.md).
 */
export function pastedAssetName(ext: string, at = nowDate()): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  const stamp = `${at.getFullYear()}-${pad(at.getMonth() + 1)}-${pad(at.getDate())}-${pad(at.getHours())}-${pad(at.getMinutes())}-${pad(at.getSeconds())}`
  const suffix = ext.startsWith('.') ? ext : ext === '' ? '' : `.${ext}`
  return `pasted-${stamp}${suffix}`
}

/** The Storage section's numbers (A3): what assets/ holds, and which of
 *  it no block names. */
export interface AssetStorageStats {
  files: number
  bytes: number
  unused: Array<{ name: string; bytes: number }>
  /** Why `unused` is held empty on this computer (backlog #1353): its index
   *  may lag the folder, so it names no file unused. Null when it can. */
  held: AssetCleanupHold | null
}

/** Why this computer lists no file as unused and cleans none up: another
 *  computer writes the folder's files (`not-writer`), or this one has not yet
 *  taken every log it has heard of, or its document is apart from the
 *  workspace's (`not-in-step`), or another computer's document is apart from
 *  this one's and may name files this one can't know of (`other-apart`). */
export type AssetCleanupHold = 'not-writer' | 'not-in-step' | 'other-apart'

/** What a cleanup of the unused attachments did (A3): how many files went to
 *  the OS trash, and each file the OS refused, by its name and its path in
 *  the folder (`assets/…`), with the OS's reason. A refusal moves on to the
 *  next file. */
export interface TrashedAssets {
  moved: number
  failed: Array<{ name: string; relPath: string; reason: string }>
  /** Set when the cleanup did nothing because this computer may not tell what is unused (backlog #1353). */
  held: AssetCleanupHold | null
}

/** The extensions a row draws in place as an image; anything else is a chip. */
export const IMAGE_EXTENSIONS: ReadonlySet<string> = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'heic', 'avif'])

export function isImageFileName(name: string): boolean {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return false
  return IMAGE_EXTENSIONS.has(name.slice(dot + 1).toLowerCase())
}

/**
 * What a file's figure under its row is (MD1, docs/plans/media-figures.md):
 * an image, a PDF (its first page; a click opens it), audio or video (with
 * the platform's controls). Anything else is a chip that opens in the OS.
 */
export type FigureKind = 'image' | 'pdf' | 'audio' | 'video'

const AUDIO_EXTENSIONS = new Set(['mp3', 'm4a', 'wav', 'ogg', 'oga', 'flac', 'aac', 'opus'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'webm', 'mov', 'ogv'])

export function figureKindOf(name: string): FigureKind | null {
  const dot = name.lastIndexOf('.')
  if (dot < 0) return null
  const ext = name.slice(dot + 1).toLowerCase()
  if (IMAGE_EXTENSIONS.has(ext)) return 'image'
  if (ext === 'pdf') return 'pdf'
  if (AUDIO_EXTENSIONS.has(ext)) return 'audio'
  if (VIDEO_EXTENSIONS.has(ext)) return 'video'
  return null
}

/** Whether a file shows as a figure under its row. */
export function hasFigure(name: string): boolean {
  return figureKindOf(name) !== null
}
