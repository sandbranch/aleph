// A card's picture, small (docs/plans/page-icons-and-covers.md, part 4b): a
// card asks `aleph-asset://thumb/<path>`, which serves the picture's copy
// from the app's cache, or the picture itself when it is small. A big
// picture with no copy yet answers nothing, and the card asks here: the
// copy is drawn on a thread of its own (`card-thumbs.worker.ts`), one at a
// time, the newest asked first, so the cards on screen now come before the
// ones scrolled past; then kept through the data service. Each picture is
// drawn once while the app runs, and once ever while its copy stays kept.

import { keepCardThumb } from '../services/node-looks.js'
import { assetUrl } from './render-links.js'
import { workerAsks } from './worker-asks.js'

/** The pictures drawn and kept (true), or that could not be (false), since the window opened. */
const done = new Map<string, boolean>()
/** The pictures asked and not yet drawn, the newest last, with whoever waits for each. */
const asked = new Map<string, Array<(made: boolean) => void>>()
let drawing = false

/** The worker stops this long after its last picture, and its memory with it: each picture it read whole stays in its heap until a collection. */
const IDLE_MS = 5000
const askWorker = workerAsks<{ seq: number; bytes: ArrayBuffer | null }>(
  () => new Worker(new URL('./card-thumbs.worker.ts', import.meta.url), { type: 'module' }),
  IDLE_MS,
)

/** The picture at `path` drawn small on the worker's thread: a WebP's bytes, or null. */
async function drawAway(path: string): Promise<ArrayBuffer | null> {
  return (await askWorker({ url: assetUrl(path) }))?.bytes ?? null
}

/** Whether the picture at `path` was drawn small since the window opened. */
export function cardThumbMade(path: string): boolean {
  return done.get(path) === true
}

/** Draws the picture at `path` small and keeps it; true once its copy is kept, false when it can't be drawn. */
export function makeCardThumb(path: string): Promise<boolean> {
  const known = done.get(path)
  if (known !== undefined) return Promise.resolve(known)
  return new Promise((resolve) => {
    const waiters = asked.get(path) ?? []
    // Asked again: it moves to the newest.
    asked.delete(path)
    asked.set(path, [...waiters, resolve])
    void drawNext()
  })
}

async function drawNext(): Promise<void> {
  if (drawing) return
  const path = [...asked.keys()].pop()
  if (path === undefined) return
  drawing = true
  const waiters = asked.get(path) ?? []
  asked.delete(path)
  const bytes = await drawAway(path)
  const made =
    bytes !== null &&
    (await keepCardThumb(path, bytes).catch(() => {
      // why: a copy that can't be kept is drawn again at the next open; the card shows the picture itself meanwhile.
      return false
    }))
  done.set(path, made)
  drawing = false
  for (const w of waiters) w(made)
  void drawNext()
}
