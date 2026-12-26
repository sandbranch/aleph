// A block's note: plain text written as body lines under its heading, after
// the drawer and before the children (O6, docs/plans/o6-block-notes.md).

/**
 * A line the parser would read as a heading, a property drawer's start, or
 * Org's planning line (O8b) when it lands directly under the heading,
 * indented or not. A bare `:END:` is not one: it closes only the property
 * drawer, which a note never sits in, and Emacs's other drawers
 * (`:LOGBOOK:`) keep theirs as they are.
 */
const STRUCTURAL = /^,*(\*+( |$)|\s*:PROPERTIES:$|\s*(CLOSED|SCHEDULED|DEADLINE): )/u
/** The same line with the comma `escapeNoteLine` put in front of it. */
const ESCAPED = /^,+(\*+( |$)|\s*:PROPERTIES:$|\s*(CLOSED|SCHEDULED|DEADLINE): )/u

/**
 * Org's comma escape: a note line that would read as structure (`* x`, a
 * `:PROPERTIES:` line) gets one more leading comma. A line that already
 * starts with commas before such text gets one more too, so it reads back
 * unchanged.
 */
export function escapeNoteLine(line: string): string {
  return STRUCTURAL.test(line) ? `,${line}` : line
}

/** The line `escapeNoteLine` was given. */
export function unescapeNoteLine(line: string): string {
  return ESCAPED.test(line) ? line.slice(1) : line
}

/**
 * A note as the file holds it: LF line endings, no trailing whitespace, no
 * blank lines before the first line of text or after the last. The parser
 * reads a note back in exactly this form, so the index and the file agree.
 */
export function normalizeNote(note: string): string {
  const lines = note
    .replace(/\r\n?/gu, '\n')
    .split('\n')
    .map(l => l.trimEnd())
  let start = 0
  let end = lines.length
  while (start < end && lines[start] === '') start += 1
  while (end > start && lines[end - 1] === '') end -= 1
  return lines.slice(start, end).join('\n')
}

/** The body lines a note is written as, escaped. None for an empty note. */
export function noteBodyLines(note: string): string[] {
  return note === '' ? [] : note.split('\n').map(escapeNoteLine)
}
