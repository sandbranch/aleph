// A listing of a folder of the identity folder that can outlive a pass
// (docs/plans/n1-review2-fixes.md, section 4.2). A pass examines a bounded
// number of names, so a folder someone filled with names takes several
// passes to read whole. A listing that resumes keeps its directory open
// between passes and goes on where the last pass stopped, and an entry a pass
// could not deal with is handed back and met first by the next pass, so the
// listing never moves past a name it could not examine. Planted names then
// delay a document and can't hide it.
//
// A listing that resumes is kept by its folder's path, and at most
// `KEPT_SCANS` are kept: keeping one more closes the oldest. A kept listing
// is closed once it reaches its folder's end, when the service stops, and
// when another workspace is open (`closeScans`). A listing that starts over
// is closed at the end of its pass whatever it reached.

import { opendirSync, type Dir, type Dirent } from 'node:fs'

/** The most listings kept open between passes. */
const KEPT_SCANS = 4
/** The entries the system hands over at each read of a directory. */
const BUFFER_SIZE = 256

/** One pass's turn at the listing of `dir`. */
export interface Scan {
  /** The next entry, or null once the folder's end is reached. */
  next(): Dirent | null
  /** Hands back the entry `next` just gave: the pass could not deal with it, and the next pass meets it first. */
  back(entry: Dirent): void
  /** Ends this pass's turn: a listing that resumes and has not reached the end keeps its place, any other is closed. */
  done(): void
  /** Whether the folder's end was reached in this turn. */
  readonly ended: boolean
}

/** A listing between passes: its open directory, and the entries handed back, met first. */
interface Place {
  handle: Dir
  handedBack: Dirent[]
}

/** The listings kept between passes, by folder, oldest first. */
const kept = new Map<string, Place>()

function close(handle: Dir): void {
  try {
    handle.closeSync()
  } catch {
    // why: a directory that won't close holds nothing more for us, and a listing of it starts over.
  }
}

/** Opens `dir` for listing, or null when it won't open: a missing or unreadable folder holds no entries. */
function opened(dir: string): Dir | null {
  try {
    return opendirSync(dir, { bufferSize: BUFFER_SIZE })
  } catch {
    // why: a folder that won't open is a listing that has ended with no entries; the next pass tries again.
    return null
  }
}

/** The next entry of `handle`, or null at its end, when it fails, or when there is none. */
function readFrom(handle: Dir | null): Dirent | null {
  if (handle === null) return null
  try {
    return handle.readSync()
  } catch {
    // why: a folder that fails part-way has ended for this listing, and the next pass lists it from the start.
    return null
  }
}

/** Keeps `place` as the listing of `dir`, closing the one it replaces and, past `KEPT_SCANS`, the oldest. */
function keep(dir: string, place: Place): void {
  const replaced = kept.get(dir)
  if (replaced !== undefined) {
    kept.delete(dir)
    if (replaced.handle !== place.handle) close(replaced.handle)
  }
  while (kept.size >= KEPT_SCANS) {
    const [oldest] = kept
    if (oldest === undefined) break
    kept.delete(oldest[0])
    close(oldest[1].handle)
  }
  kept.set(dir, place)
}

/** The listing of `dir`: where the last pass left it when `resume` is true and one is kept, else from the start. */
export function openScan(dir: string, resume: boolean): Scan {
  const resumed = resume ? kept.get(dir) : undefined
  if (resumed !== undefined) kept.delete(dir)
  let handle = resumed?.handle ?? opened(dir)
  const handedBack = resumed?.handedBack ?? []
  let ended = handle === null && handedBack.length === 0
  let finished = false

  /** Closes the directory: its end was reached, it failed, or the pass is done with a listing that starts over. */
  const shut = (): void => {
    if (handle !== null) close(handle)
    handle = null
  }

  return {
    next() {
      if (finished) return null
      const first = handedBack.shift()
      if (first !== undefined) return first
      const entry = readFrom(handle)
      if (entry === null) {
        shut()
        ended = true
      }
      return entry
    },
    back(entry) {
      if (!finished) handedBack.unshift(entry)
    },
    done() {
      if (finished) return
      finished = true
      if (resume && !ended && handle !== null) keep(dir, { handle, handedBack })
      else shut()
    },
    get ended() {
      return ended
    },
  }
}

/** Closes every kept listing: the service stopped, or another workspace is open. */
export function closeScans(): void {
  for (const place of kept.values()) close(place.handle)
  kept.clear()
}

/** How many listings are kept open between passes (for tests). */
export function keptScans(): number {
  return kept.size
}
