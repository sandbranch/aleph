// The save thread (EA15b part 2d, docs/plans/ea15-the-budgets.md, decision
// 9): a large save's texts made into bytes off the main process. Each text
// is encoded to UTF-8 behind git's blob header, as `EncodedText` frames it,
// and hashed for its blob id; the bytes go back by transfer, with no copy.
// Under Electron the encoding costs about 1.65 ms a MB, 35 ms for a 21.6 MB
// file, which a rename's catch-up has no room for.
//
// A text held as its parts (E107, `./org-sync/text-parts.ts`) comes a chunk
// a message, each sent once the one before is written: the thread writes the
// staged file and its copy as they come (`./parts-file.ts`) and answers the
// blob id at the end, so neither side holds the whole text.
//
// It also checkpoints the index's WAL after a large write of your own
// (EA15b part 16, E95), on a connection of its own opened for it: 480 ms at
// 500,000 blocks after a tag came off 22,951 rows, on the main process
// before.

// The app's clock, set before any module below reads the time (./clock-start.ts).
import './clock-start.js'
import { createHash } from 'node:crypto'
import { parentPort } from 'node:worker_threads'
import Database from 'better-sqlite3'
import { PartsFile, type WrittenParts } from './parts-file.js'
import { present } from '@aleph/shared'

export type BytesRequest =
  | {
      id: number
      /** Each text by its file's path. */
      texts: Array<[path: string, text: string]>
    }
  /** The index at `checkpoint` checkpointed, PASSIVE: what no reader holds is copied into the database. */
  | { id: number; checkpoint: string }
  /** A chunk of a text written from its parts, to `file` and `copy` after the chunks before it; `end` closes them and hashes the file. */
  | { id: number; parts: { file: string; copy: string }; chunk: string; end: boolean }
  /** A text written from its parts stopped: its files closed and removed. */
  | { id: number; dropParts: string }

export type BytesAnswer =
  | {
      id: number
      /** Each text's blob id, its framed bytes (the header, then the file's), and the file's size. */
      made: Array<[path: string, blob: string, framed: ArrayBuffer, size: number]>
    }
  | { id: number; error: string }
  /** The checkpoint's answer: the WAL's frames, and those copied. */
  | { id: number; checkpointed: { log: number; copied: number } }
  /** A chunk written: the text's blob id and size once it ended, null before. */
  | { id: number; wrote: WrittenParts | null }

/** The texts being written from their parts, by their staged file. */
const writing = new Map<string, PartsFile>()

/** A chunk of a text written from its parts (`PartsFile`), or its stop. */
function onParts(req: Extract<BytesRequest, { parts: unknown } | { dropParts: string }>): BytesAnswer {
  if ('dropParts' in req) {
    writing.get(req.dropParts)?.abort()
    writing.delete(req.dropParts)
    return { id: req.id, wrote: null }
  }
  const { file, copy } = req.parts
  try {
    let out = writing.get(file)
    if (out === undefined) writing.set(file, (out = new PartsFile(file, copy)))
    out.write(req.chunk)
    if (!req.end) return { id: req.id, wrote: null }
    writing.delete(file)
    return { id: req.id, wrote: out.end() }
  } catch (err) {
    // why: the main process takes the error as the answer, and writes the text itself (`SaveFlight`).
    writing.get(file)?.abort()
    writing.delete(file)
    return { id: req.id, error: err instanceof Error ? err.message : String(err) }
  }
}

parentPort?.on('message', (req: BytesRequest) => {
  if ('parts' in req || 'dropParts' in req) {
    parentPort?.postMessage(onParts(req) satisfies BytesAnswer)
    return
  }
  if ('checkpoint' in req) {
    try {
      const db = new Database(req.checkpoint, { fileMustExist: true })
      try {
        const [row] = db.pragma('wal_checkpoint(PASSIVE)') as Array<{ busy: number; log: number; checkpointed: number }>
        present(parentPort).postMessage({ id: req.id, checkpointed: { log: row?.log ?? 0, copied: row?.checkpointed ?? 0 } } satisfies BytesAnswer)
      } finally {
        db.close()
      }
    } catch (err) {
      // why: the error goes back in the answer, and the main process rejects the request's promise with it.
      present(parentPort).postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) } satisfies BytesAnswer)
    }
    return
  }
  try {
    const made: Array<[string, string, ArrayBuffer, number]> = []
    for (const [path, text] of req.texts) {
      const size = Buffer.byteLength(text, 'utf8')
      const head = `blob ${size}\0`
      // A buffer of its own, outside the pool, so its memory can be handed over.
      const buf = Buffer.allocUnsafeSlow(head.length + size)
      buf.write(head, 0, 'latin1')
      buf.write(text, head.length, 'utf8')
      const blob = createHash('sha1').update(buf).digest('hex')
      made.push([path, blob, buf.buffer, size])
    }
    present(parentPort).postMessage({ id: req.id, made } satisfies BytesAnswer, made.map(m => m[2]))
  } catch (err) {
    // why: the error goes back in the answer, and the main process rejects the request's promise with it.
    present(parentPort).postMessage({ id: req.id, error: err instanceof Error ? err.message : String(err) } satisfies BytesAnswer)
  }
})
