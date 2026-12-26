// Org link scanning — a byte-faithful port of the Rust `walk_link`,
// `flatten_org_label`, `parse_org_link` and `parse_sole_placement_heading`.
//
// `flattenOrgLabel` reads a label's text in `label-reading.ts`, which works on
// the string and gives no offsets.
//
// WHY BYTES. The Rust operates on `&[u8]` and returns byte offsets. JavaScript
// string indices are UTF-16 code units. `ACME.org` contains 40 link labels with
// non-ASCII characters ("Reunião sobre coisas", "Bruno"), so a port using
// String.indexOf/slice would compute offsets that disagree with the Rust and
// corrupt those labels. Every scanner here therefore works on a Uint8Array.
//
// See docs/plans/a1-org-spec/read-path.md and compat-and-edges.md.

import { codeTitle, escapeOrgLabel, present, unescapeOrgLabel } from '@aleph/shared'
import { labelText } from './label-reading.js'

const enc = new TextEncoder()
const dec = new TextDecoder()

function toBytes(s: string): Uint8Array {
  return enc.encode(s)
}

function fromBytes(b: Uint8Array): string {
  return dec.decode(b)
}

function startsWithAt(bytes: Uint8Array, at: number, needle: Uint8Array): boolean {
  if (at + needle.length > bytes.length) return false
  for (let i = 0; i < needle.length; i++) {
    if (bytes[at + i] !== needle[i]) return false
  }
  return true
}

const ID_PREFIX = enc.encode('[[id:')
const REF_PREFIX = enc.encode('[[ref:')
const BRACKET = 0x5d // ']'
const OPEN_BRACKET = 0x5b // '['

/**
 * Where the label of a link whose id starts at `idStart` begins: past the
 * id's first `]` and the `[` that must follow it. Null when the id has no end
 * or no label follows. The `id:` and `ref:` walkers share it; each counts its
 * label's brackets its own way (below).
 */
function labelStartOf(bytes: Uint8Array, idStart: number): number | null {
  let idEnd = -1
  for (let i = idStart; i < bytes.length; i++) {
    if (bytes[i] === BRACKET) { idEnd = i; break }
  }
  if (idEnd < 0 || bytes[idEnd + 1] !== OPEN_BRACKET) return null
  return idEnd + 2
}

/**
 * Where the label that starts at `labelStart` ends: the first `]]` at depth 1.
 * Every `[[id:` opens a level and so does `other`'s prefix when one is given
 * (the `ref:` walker); the `[[id:` test comes first. Null when
 * the label never closes.
 */
function labelEndOf(bytes: Uint8Array, labelStart: number, other: Uint8Array | null): number | null {
  let depth = 1
  let j = labelStart
  while (j < bytes.length) {
    if (startsWithAt(bytes, j, ID_PREFIX)) {
      depth += 1
      j += 5
    } else if (other !== null && startsWithAt(bytes, j, other)) {
      depth += 1
      j += other.length
    } else if (bytes[j] === BRACKET && bytes[j + 1] === BRACKET) {
      if (depth === 1) return j
      depth -= 1
      j += 2
    } else {
      j += 1
    }
  }
  return null
}

/**
 * Byte offsets of an `[[id:UUID][LABEL]]` starting at `start`.
 * Returns `[idStart, labelStart, labelEnd]` where
 *   uuid  = bytes[idStart .. labelStart - 2]
 *   label = bytes[labelStart .. labelEnd]
 *   next  = labelEnd + 2
 * Depth-counts nested `[[id:` so a label containing a link is matched whole.
 */
export function walkLink(
  bytes: Uint8Array,
  start: number,
): [number, number, number] | null {
  if (!startsWithAt(bytes, start, ID_PREFIX)) return null
  const idSearchStart = start + 5
  const labelStart = labelStartOf(bytes, idSearchStart)
  if (labelStart === null) return null
  const labelEnd = labelEndOf(bytes, labelStart, null)
  return labelEnd === null ? null : [idSearchStart, labelStart, labelEnd]
}

// A link label is escaped the way Org writes one; the pair lives in
// `@aleph/shared` so the renderer, which doesn't load this package, reads
// and writes labels the same way.
export { escapeOrgLabel, unescapeOrgLabel }

/**
 * Collapse every `[[id:UUID][LABEL]]` — every `[[file:PATH][LABEL]]`
 * attachment link, and every web link — recursively, to its plain-text
 * label (a web link with no label to its address). Nested links are
 * flattened so the org file emits a single clean label. Inline code and
 * emphasis read as their text, with no markers (C2, E1), found around the
 * links, kept whole, as the editor finds them.
 *
 * Content with a line break is a code block's (C3): it goes by its first
 * line with text, as written, since code holds no links.
 */
export function flattenOrgLabel(s: string): string {
  if (s.includes('\n')) return codeTitle(s)
  // Inner labels come out whole: a caller that writes the result as a label
  // escapes it again. (The text pieces have dropped every zero-width space,
  // a label's escapes with them.)
  return labelText(s)
}

/**
 * A link's label, as written between `][` and `]]`, as the text of a row
 * the link turns into (backlog #1850): the label's words (`flattenOrgLabel`),
 * written with the label's own escape, so a reader of the row reads them as
 * the label read, and no marker in them opens Org's emphasis or code.
 */
export function labelAsText(label: string): string {
  return escapeOrgLabel(flattenOrgLabel(label))
}

/**
 * Parse a string that is EXACTLY one `[[id:UUID][label]]` link and nothing
 * else. Trailing prose means the heading is content that mentions a block,
 * not a clone of it — so this returns null and the caller treats it as a
 * normal block. Getting this wrong deletes the heading and all its children.
 */
export function parseOrgLink(s: string): { uuid: string; label: string } | null {
  const trimmed = s.trim()
  const bytes = toBytes(trimmed)
  const hit = walkLink(bytes, 0)
  if (!hit) return null
  const [idSearchStart, labelStart, labelEnd] = hit
  const trail = labelEnd + 2
  if (fromBytes(bytes.subarray(trail)).trim() !== '') return null
  const uuid = fromBytes(bytes.subarray(idSearchStart, labelStart - 2))
  const label = fromBytes(bytes.subarray(labelStart, labelEnd))
  return { uuid, label: flattenOrgLabel(label) }
}

/**
 * A heading-level sole link in either `[[id:UUID][label]]` (categorization
 * placement) or `[[ref:UUID][label]]` (reference placement) form.
 *
 * The `ref:` walker is deliberately a SEPARATE scanner from `walkLink`: it
 * counts both prefixes and advances by 6 rather than 5. Unifying them changes
 * which headings are treated as clones.
 */
export function parseSolePlacementHeading(
  s: string,
): { uuid: string; label: string; isReference: boolean } | null {
  const trimmed = s.trim()
  const asId = parseOrgLink(trimmed)
  if (asId) return { ...asId, isReference: false }

  const bytes = toBytes(trimmed)
  if (!startsWithAt(bytes, 0, REF_PREFIX)) return null
  const idSearchStart = 6
  const labelStart = labelStartOf(bytes, idSearchStart)
  if (labelStart === null) return null
  const labelEnd = labelEndOf(bytes, labelStart, REF_PREFIX)
  if (labelEnd === null) return null
  if (fromBytes(bytes.subarray(labelEnd + 2)).trim() !== '') return null
  return {
    uuid: fromBytes(bytes.subarray(idSearchStart, labelStart - 2)),
    label: flattenOrgLabel(fromBytes(bytes.subarray(labelStart, labelEnd))),
    isReference: true,
  }
}

/** `[[id:UUID]]` or `[[ref:UUID]]` alone: a link with no label, as Emacs lets one be typed. */
const BARE_LINK = /^\[\[(id|ref):([^[\]]+)\]\]$/u

/**
 * A heading with no drawer, read as a placement line (CLAUDE.md, rule 2):
 * its whole text one `id:` or `ref:` link, labelled or not. Aleph writes its
 * placement lines with their node's name as the label; one typed in Emacs
 * with none (`[[id:X]]`) places the node as well, its label empty, and the
 * next save writes the name in (the user's answer, 2026-11-26). The drawer
 * alone tells a place from a row, so only a reader of a file's heading lines
 * with no drawer calls this; a row's text goes by
 * `parseSolePlacementHeading`, which needs the label.
 */
export function parsePlacementLine(
  s: string,
): { uuid: string; label: string; isReference: boolean } | null {
  const labelled = parseSolePlacementHeading(s)
  if (labelled !== null) return labelled
  const bare = BARE_LINK.exec(s.trim())
  return bare === null ? null : { uuid: present(bare[2]), label: '', isReference: bare[1] === 'ref' }
}
