// The map's cutting thread (docs/plans/map-section.md, part 5): pieces cut
// from the built-in ones above them, off the main process's own thread. Keeps
// the last few parents indexed, since a view asks many children of one.

// The app's clock, set before any module below reads the time (./clock-start.ts).
import '../clock-start.js'
import { parentPort } from 'node:worker_threads'
import { gunzipSync } from 'node:zlib'
import { TileCutter } from './tile-cut.js'
import { present } from '@aleph/shared'

export interface CutRequest {
  id: number
  /** The parent piece, gzipped as the archive keeps it. */
  parent: Uint8Array
  parentZ: number
  parentX: number
  parentY: number
  z: number
  x: number
  y: number
}

export type CutAnswer = { id: number; data: Uint8Array } | { id: number; error: string }

/** How many parents stay indexed. */
const KEPT = 8
const cutters = new Map<string, TileCutter>()

parentPort?.on('message', (req: CutRequest) => {
  try {
    const key = `${req.parentZ}/${req.parentX}/${req.parentY}`
    let cutter = cutters.get(key)
    if (cutter === undefined) {
      cutter = new TileCutter(gunzipSync(req.parent), req.parentZ, req.parentX, req.parentY)
      cutters.set(key, cutter)
      if (cutters.size > KEPT) cutters.delete(present(cutters.keys().next().value))
    } else {
      // The parent used last, kept longest.
      cutters.delete(key)
      cutters.set(key, cutter)
    }
    const data = cutter.cut(req.z, req.x, req.y)
    present(parentPort).postMessage({ id: req.id, data } satisfies CutAnswer, [data.buffer as ArrayBuffer])
  } catch (err) {
    // why: the error goes back to the asker in the reply.
    present(parentPort).postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) } satisfies CutAnswer)
  }
})
