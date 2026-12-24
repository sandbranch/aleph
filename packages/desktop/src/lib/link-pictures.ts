// A web link card's picture, for the phone (backlog #1788): once a window
// shows a card whose page has a picture, it asks the main process whether
// the open workspace's folder lacks the copy the phone draws. When it does,
// the copy is made on a thread of its own (`link-pictures.worker.ts`) from
// the picture the card already holds, and its bytes go to the main process,
// which writes the file into `.aleph/link-pictures/` and names it in the
// page kept for the phone. No main thread decodes anything: the window's
// stays with its frames, and the main process checks for a file and writes
// a few KB. One picture at a time. A picture the worker can't read is not
// tried again while the window is open, unless its page is read afresh.

import type { LinkPreview } from '@aleph/shared'
import { bridgeOrNone } from './bridge-or-none.js'
import type { LinkPictureAnswer } from './link-picture-shrink.js'
import { workerAsks } from './worker-asks.js'

/** The pictures the worker couldn't read, by address: the picture as it was. */
const unread = new Map<string, string>()
/** The pictures asked, one at a time, in the order the cards showed. */
let chain: Promise<void> = Promise.resolve()

/** The worker stops this long after its last picture, and its memory with it: a picture is decoded whole there. */
const IDLE_MS = 5000
const askWorker = workerAsks<LinkPictureAnswer>(() => new Worker(new URL('./link-pictures.worker.ts', import.meta.url), { type: 'module' }), IDLE_MS)

/** The copy of the picture in `image`, made on the worker's thread: its bytes, or null. */
async function shrinkAway(image: string): Promise<ArrayBuffer | null> {
  return (await askWorker({ image }))?.bytes ?? null
}

/** Whether the open workspace's folder lacks the phone's copy of `url`'s card picture; false with no bridge. */
async function linkPictureWanted(url: string): Promise<boolean> {
  try {
    return (await bridgeOrNone()?.linkPictureWanted?.(url)) === true
  } catch {
    // why: an answer that can't come makes no copy now; the card asks again the next time it shows.
    return false
  }
}

/** Hands the phone's copy of `url`'s card picture to the main process, which writes it into the folder. */
async function writeLinkPicture(url: string, bytes: ArrayBuffer): Promise<void> {
  try {
    await bridgeOrNone()?.writeLinkPicture?.(url, bytes)
  } catch {
    // why: a copy that can't be written is made again the next time its card shows.
  }
}

async function make(url: string, image: string): Promise<void> {
  if (!(await linkPictureWanted(url))) return
  const bytes = await shrinkAway(image)
  if (bytes === null) unread.set(url, image)
  else await writeLinkPicture(url, bytes)
}

/**
 * Makes sure the phone has the picture of the card `preview` shows, once the
 * card has it: nothing for a player, a page with no picture or one behind a
 * sign-in. Resolves once the copy is written, or found there, or can't be made.
 */
export function makeLinkPicture(preview: LinkPreview | null): Promise<void> {
  if (preview?.player !== null || preview.image === null) return Promise.resolve()
  const { url, image } = preview
  if (unread.get(url) === image) return Promise.resolve()
  const run = chain.then(() => make(url, image))
  chain = run.catch(() => {
    // why: a picture that failed is asked again the next time its card shows; the next one waits for nothing.
  })
  return run
}
