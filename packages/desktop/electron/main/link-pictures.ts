// The pictures of the web link cards, for the phone (backlog #1788,
// docs/plans/web-link-pill.md). When a window shows a card whose page has a
// picture, it makes a copy shrunk to the card's picture on a worker of its
// own (`src/lib/link-pictures.ts`) and hands its bytes here; they go into
// the workspace folder's `.aleph/link-pictures/`, named by a hash of the
// address, and the card's page kept for the phone names the file
// (`link-previews-kept.ts`), so the phone draws it without reading the web.
// A copy is a few KB: the middle of the picture at the card's proportions,
// 288 by 192 pixels at most, a JPEG, or a PNG for a picture that is
// see-through.
//
// This process decodes nothing: it looks for a file and writes the bytes
// it is given, each through node's thread pool. The folder syncs, so it
// holds the pictures alone, no lock and no list, and each is made again
// from the web: a file missing is written again the next time its card
// shows. The work runs one step at a time, in the order it was asked, so a
// card taken off while its picture is written loses the file after it lands.

import { createHash } from 'node:crypto'
import { mkdir, rename, rm, stat, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { LINK_PICTURES_DIR } from '@aleph/shared'

export type LinkPictureKind = 'jpg' | 'png'
const KINDS: readonly LinkPictureKind[] = ['jpg', 'png']
/** The largest copy taken: a PNG of 288 by 192 pixels holds about 220 KB at most. */
export const MAX_PICTURE_BYTES = 512 * 1024

/** The path of `url`'s card's picture in the folder: a hash of the address, so the name says nothing of it. */
export function linkPicturePath(url: string, kind: LinkPictureKind): string {
  return `${LINK_PICTURES_DIR}/${createHash('sha256').update(url).digest('hex').slice(0, 32)}.${kind}`
}

/** The kind of a copy's bytes, read from their first bytes; null for anything but a JPEG or a PNG. */
export function pictureKind(bytes: Uint8Array): LinkPictureKind | null {
  if (bytes.length > 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg'
  if (bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'png'
  return null
}

/** The pictures' work, one step at a time, in the order it was asked. */
let queue: Promise<void> = Promise.resolve()

function inTurn<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work)
  queue = run.then(
    () => undefined,
    () => undefined,
  )
  return run
}

/** Once the pictures' work asked so far is done. */
export function linkPicturesSettled(): Promise<void> {
  return queue
}

async function isFile(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    // why: a file that can't be read is missing: it is written again.
    return false
  }
}

/**
 * The picture of `url`'s card in `folder`, its path: the one its kept page
 * names first (`was`), then either kind; null when there is none.
 */
export function findLinkPicture(folder: string, url: string, was: string | null = null): Promise<string | null> {
  return inTurn(async () => {
    const paths = [...new Set([...(was === null ? [] : [was]), ...KINDS.map((kind) => linkPicturePath(url, kind))])]
    for (const path of paths) if (await isFile(join(folder, path))) return path
    return null
  })
}

/**
 * Writes the window's copy of `url`'s card picture into `folder`, by a
 * rename so a reader never sees half of one; the other kind's file goes.
 * Its path, or null for bytes that are no JPEG or PNG, past
 * `MAX_PICTURE_BYTES`, or that couldn't be written.
 */
export function writeLinkPicture(folder: string, url: string, bytes: Uint8Array): Promise<string | null> {
  const kind = pictureKind(bytes)
  if (kind === null || bytes.length > MAX_PICTURE_BYTES) return Promise.resolve(null)
  return inTurn(async () => {
    const path = linkPicturePath(url, kind)
    const file = join(folder, path)
    const tmp = `${file}.${process.pid}.tmp`
    try {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(tmp, bytes)
      await rename(tmp, file)
      for (const other of KINDS) if (other !== kind) await rm(join(folder, linkPicturePath(url, other)), { force: true })
      return path
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => {
        // why: a part file left behind is overwritten by the next write of the same picture.
      })
      console.error('[link-pictures] a card’s picture could not be written; it is made again when the card shows:', err)
      return null
    }
  })
}

/** Removes the picture of `url`'s card from `folder`, of either kind: its card was taken off, or its page went. */
export function removeLinkPicture(folder: string, url: string): Promise<void> {
  return inTurn(async () => {
    for (const kind of KINDS) {
      try {
        await rm(join(folder, linkPicturePath(url, kind)), { force: true })
      } catch {
        // why: a picture that can't be removed now stays as a file nothing names: the phone reads only the pictures its snapshot names.
      }
    }
  })
}
