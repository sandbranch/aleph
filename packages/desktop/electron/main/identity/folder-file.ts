// Every open, read and write of a file under the workspace's
// `.aleph/identity/` (docs/plans/n1-review2-fixes.md, section 4.1). Anyone who
// can write to the folder can put a link, a pipe, a device or a very large
// file where a document belongs, so nothing here trusts a file before it is
// open:
//
// - `fileAt` takes the stat of the name itself, so a link is seen as a link.
// - `readFileAt` opens without following a link and without waiting, takes
//   the stat again from the open file, and reads at most `FILE_LIMIT + 1`
//   bytes. The file that was checked is the file that is read.
// - `writeNew` and `writeOver` make each folder of the path one level at a
//   time, stop at a level that is a link or a file, check the folder's real
//   path, and create every file with the `wx` flag, which never follows a link
//   at the last name of a path. A write over a file goes through a staged file
//   with a random name, made the same way, then renamed into place.
//
// The rest of the identity code reaches the folder through `folder-carrier.ts`,
// which calls these.

import { randomBytes } from 'node:crypto'
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, realpathSync, renameSync, rmSync, writeFileSync, type Stats } from 'node:fs'
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path'
import { SYNC_PLACEHOLDERS } from '@aleph/shared'
import { placeholderPaths } from '../workspace-folder.js'

/** The largest file a reader opens, in bytes (a record is about 600). Moved here from folder-carrier.ts. */
export const FILE_LIMIT = 4096

/** What stands at a path of the identity folder, from the stat of the name itself, so a link is seen as a link. */
export type FileAt =
  | { kind: 'missing' }
  /** A sync service's placeholder stands beside the path (iCloud's on macOS 13, Nextcloud's, ownCloud's, #1942), with the service's code. */
  | { kind: 'placeholder'; stamp: string; code: string }
  /** A link, a folder, a FIFO, a device, or a file over the limit: never opened. */
  | { kind: 'other'; stamp: string }
  /** A plain file within the limit. `noBlocks` is true on macOS when its size is above zero and takes no blocks. */
  | { kind: 'file'; stamp: string; noBlocks: boolean }

/** What a write did: wrote the file, found one already at its name (`writeNew` alone), or failed (logged by its code). */
type Written = 'written' | 'exists' | 'failed'

/**
 * The flags a read opens with. `O_NOFOLLOW` refuses a link and `O_NONBLOCK`
 * keeps a FIFO from holding the process. Windows has neither in `constants`,
 * so there the `lstat` in `fileAt`, taken just before, is the guard.
 */
const optional: Partial<Record<string, number>> = constants
const READ_FLAGS = constants.O_RDONLY | (optional.O_NOFOLLOW ?? 0) | (optional.O_NONBLOCK ?? 0)
const IS_MAC = process.platform === 'darwin'

/** A file's stamp: its inode, size and time. A file is read again once its stamp changes, and a rename gives it a new inode. */
const stampOf = (stat: Stats): string => `${stat.ino}:${stat.size}:${stat.mtimeMs}`

/** The stat of the name `path` itself (a link's, never its target's), or null when there is none. */
function lstatOf(path: string): Stats | null {
  try {
    return lstatSync(path)
  } catch {
    // why: an absent name has no stat; one whose stat fails reads as absent, and a write to it reports the rest.
    return null
  }
}

export function fileAt(path: string): FileAt {
  const stat = lstatOf(path)
  if (stat === null) {
    for (const [i, placeholder] of placeholderPaths(path).entries()) {
      const held = lstatOf(placeholder)
      if (held !== null) return { kind: 'placeholder', stamp: stampOf(held), code: SYNC_PLACEHOLDERS[i]?.code ?? '' }
    }
    return { kind: 'missing' }
  }
  if (!stat.isFile() || stat.size > FILE_LIMIT) return { kind: 'other', stamp: stampOf(stat) }
  return { kind: 'file', stamp: stampOf(stat), noBlocks: IS_MAC && stat.size > 0 && stat.blocks === 0 }
}

/** The text of the plain file at `path`, with the stamp of the file that was read, or null. */
export function readFileAt(path: string): { stamp: string; text: string } | null {
  let fd: number
  try {
    fd = openSync(path, READ_FLAGS)
  } catch {
    // why: a link (ELOOP), an absent file or one that won't open holds no document.
    return null
  }
  try {
    const stat = fstatSync(fd)
    if (!stat.isFile() || stat.size > FILE_LIMIT) return null
    const buffer = Buffer.alloc(FILE_LIMIT + 1)
    let got = 0
    for (let n = readSync(fd, buffer, got, buffer.length - got, null); n > 0; n = readSync(fd, buffer, got, buffer.length - got, null)) {
      got += n
      if (got === buffer.length) break
    }
    // A file that grew past the limit since its stat is no document either.
    if (got > FILE_LIMIT) return null
    return { stamp: stampOf(stat), text: buffer.toString('utf8', 0, got) }
  } catch {
    // why: a file that fails part-way holds no document, and the next pass reads it again.
    return null
  } finally {
    closeSync(fd)
  }
}

function failed(code: string | undefined): 'failed' {
  // why: the next tick writes again; the code alone is logged, since the document is public but its path names a person.
  console.warn(`[identity] a file in the workspace's identity folder could not be written (${code ?? 'unknown'})`)
  return 'failed'
}

const codeOf = (error: unknown): string | undefined => (error as NodeJS.ErrnoException).code

/** Whether `at` is a folder itself, not a link or a file, made when absent. Throws when it can't be made. */
function folderAt(at: string): boolean {
  if (lstatOf(at) === null) {
    try {
      mkdirSync(at)
    } catch (error) {
      // why: a folder made since the stat is another computer's, and the stat below judges it.
      if (codeOf(error) !== 'EEXIST') throw error
    }
  }
  return lstatOf(at)?.isDirectory() === true
}

/**
 * Whether `dir`, a folder at or under `root` (`<workspace>/.aleph/identity`),
 * is one a write may land in: each level from `root` down is made one at a
 * time when absent, and must be a folder, not a link or a file; then the
 * folder's real path must be the one under `<workspace>/.aleph` that its
 * levels name. `<workspace>/.aleph` itself may sit behind a link, as the
 * workspace folder may. `checked` holds the folders a pass has passed already,
 * so each is walked once a pass. Throws when a folder can't be made.
 */
function holds(root: string, dir: string, checked: Set<string> | undefined): boolean {
  if (checked?.has(dir) === true) return true
  const rel = relative(root, dir)
  if (rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) return false
  const levels = [basename(root), ...(rel === '' ? [] : rel.split(sep))]
  const base = dirname(root)
  mkdirSync(base, { recursive: true })
  let at = base
  for (const level of levels) {
    at = join(at, level)
    if (!folderAt(at)) return false
  }
  if (realpathSync(dir) !== join(realpathSync(base), ...levels)) return false
  checked?.add(dir)
  return true
}

/**
 * Creates `path` under `root` with `text`. Never follows a link, at any level.
 * `checked` is the pass's set of folders already walked.
 */
export function writeNew(root: string, path: string, text: string, checked?: Set<string>): Written {
  try {
    if (!holds(root, dirname(path), checked)) return failed('ENOTDIR')
    writeFileSync(path, text, { flag: 'wx' })
    return 'written'
  } catch (error) {
    // why: anything at the name, a link included, is `exists` for the caller to judge; any other failure is logged by its code.
    return codeOf(error) === 'EEXIST' ? 'exists' : failed(codeOf(error))
  }
}

/**
 * Writes `text` over whatever is at `path` under `root`, through a staged file
 * renamed into place. The staged name is random and made with `wx`, so a link
 * planted where a staged file could go is never written through, and the
 * rename replaces a link at `path` itself, never its target.
 */
export function writeOver(root: string, path: string, text: string, checked?: Set<string>): 'written' | 'failed' {
  let staged: string | null = null
  try {
    if (!holds(root, dirname(path), checked)) return failed('ENOTDIR')
    staged = `${path}.${randomBytes(8).toString('hex')}.writing`
    writeFileSync(staged, text, { flag: 'wx' })
    renameSync(staged, path)
    return 'written'
  } catch (error) {
    // why: the staged file goes, the failure is logged by its code, and the next tick writes again.
    if (staged !== null) rmSync(staged, { force: true })
    return failed(codeOf(error))
  }
}
