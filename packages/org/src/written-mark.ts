// The written mark (backlog #1845, docs/plans/sync-order.md): the comment line a session's save ends each org
// file with, holding the git blob id of the rest of the file, so a file says by itself that Aleph wrote it,
// whatever a sync service brings before or after it. The parser and the serializer never see it: it is added
// as a save lands and taken off as a file is read.

/** What the mark's line starts with: an Org comment. */
export const WRITTEN_MARK_PREFIX = '# Written by Aleph: '

/** The hex characters of a blob id. */
const BLOB_HEX = 40

/** The mark's line in bytes, its newline included: 61. */
const MARK_LINE_BYTES = WRITTEN_MARK_PREFIX.length + BLOB_HEX + 1

const PREFIX_BYTES = new TextEncoder().encode(WRITTEN_MARK_PREFIX)
const NEWLINE = 0x0a

/** The line that marks a file whose text without it has the blob id `blob`. */
export function writtenMarkLine(blob: string): string {
  return `${WRITTEN_MARK_PREFIX}${blob}\n`
}

/** A file's text with its mark taken off, and the blob id the mark names; null when it holds none. */
export interface WrittenSplit<T> {
  body: T
  mark: string | null
}

/** Whether the code `c` is one of `0-9a-f`. */
const isHex = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 97 && c <= 102)

/**
 * `text` with its last mark line taken off, wherever it stands: a line that
 * starts the text or follows a newline, is the prefix and exactly 40
 * characters of `0-9a-f`, and ends with a newline. Any near miss (another
 * length, uppercase, an indent, a carriage return) is left in the text.
 */
export function splitWrittenMark(text: string): WrittenSplit<string> {
  let at = text.lastIndexOf(WRITTEN_MARK_PREFIX)
  while (at >= 0) {
    if (markAt(at, text.length, (i) => text.charCodeAt(i))) {
      const hex = at + WRITTEN_MARK_PREFIX.length
      return { body: text.slice(0, at) + text.slice(at + MARK_LINE_BYTES), mark: text.slice(hex, hex + BLOB_HEX) }
    }
    if (at === 0) break
    at = text.lastIndexOf(WRITTEN_MARK_PREFIX, at - 1)
  }
  return { body: text, mark: null }
}

/**
 * The same, read from a file's bytes: its last 61 bytes first, the mark's
 * place in a file Aleph wrote, whose body is then a view of the same bytes.
 */
export function splitWrittenMarkBytes(bytes: Uint8Array): WrittenSplit<Uint8Array> {
  const byte = (i: number) => bytes[i] ?? -1
  const last = bytes.length - MARK_LINE_BYTES
  if (last >= 0 && markAt(last, bytes.length, byte)) return { body: bytes.subarray(0, last), mark: hexOf(bytes, last) }
  const hash = PREFIX_BYTES[0] ?? 0
  // why: a negative start counts from the end in `lastIndexOf`, so the walk stops at 0 itself.
  for (let at = last > 0 ? bytes.lastIndexOf(hash, last - 1) : -1; at >= 0; at = at > 0 ? bytes.lastIndexOf(hash, at - 1) : -1) {
    if (!markAt(at, bytes.length, byte)) continue
    const body = new Uint8Array(bytes.length - MARK_LINE_BYTES)
    body.set(bytes.subarray(0, at))
    body.set(bytes.subarray(at + MARK_LINE_BYTES), at)
    return { body, mark: hexOf(bytes, at) }
  }
  return { body: bytes, mark: null }
}

/** Whether a mark line starts at `at` of a text `length` long whose code at `i` is `code(i)`; the prefix's codes are ASCII in either form. */
function markAt(at: number, length: number, code: (i: number) => number): boolean {
  if (at + MARK_LINE_BYTES > length) return false
  if (at > 0 && code(at - 1) !== NEWLINE) return false
  for (let i = 0; i < PREFIX_BYTES.length; i++) if (code(at + i) !== PREFIX_BYTES[i]) return false
  const hex = at + PREFIX_BYTES.length
  for (let i = 0; i < BLOB_HEX; i++) if (!isHex(code(hex + i))) return false
  return code(hex + BLOB_HEX) === NEWLINE
}

/** The blob id of the mark line at `at` of `bytes`. */
function hexOf(bytes: Uint8Array, at: number): string {
  let out = ''
  const hex = at + PREFIX_BYTES.length
  for (let i = 0; i < BLOB_HEX; i++) out += String.fromCharCode(bytes[hex + i] ?? 0)
  return out
}
