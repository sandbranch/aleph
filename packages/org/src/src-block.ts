import { present } from '@aleph/shared'

// A code block's source block (C3, docs/plans/code-and-type.md): the lines
// between `#+begin_src` and `#+end_src` under a `:KIND: code` heading.
//
// The code is written as typed, with Org's comma escape
// (`org-escape-code-in-string`): a line whose first non-blank text is `*` or
// `#+`, after any commas, gets one more comma in front of them, so no line of
// code reads as a heading or as the block's end. Reading takes one off
// (`org-unescape-code-in-string`).

const ESCAPE = /^([ \t]*)(,*(?:\*|#\+))/u
const UNESCAPE = /^([ \t]*,*),(\*|#\+)/u

/** `#+begin_src`, any case and indent, and what follows it: the header. */
// One space or tab, then the rest, which `readSrcBegin` trims: `[ \t]+(.*)$` is tried again from each space
// of a long run when a line separator keeps it from the line's end (#2024).
const BEGIN = /^([ \t]*)#\+begin_src(?:[ \t](.*))?$/iu
const END = /^[ \t]*#\+end_src[ \t]*$/iu

export function escapeSrcLine(line: string): string {
  return line.replace(ESCAPE, '$1,$2')
}

export function unescapeSrcLine(line: string): string {
  return line.replace(UNESCAPE, '$1$2')
}

/** A begin line's indent and header (null when it names nothing), or null for any other line. */
export function readSrcBegin(line: string): { indent: string; header: string | null } | null {
  const m = BEGIN.exec(line)
  if (m === null) return null
  const header = (m[2] ?? '').trim()
  return { indent: present(m[1]), header: header === '' ? null : header }
}

export function isSrcEnd(line: string): boolean {
  return END.test(line)
}

/**
 * A line of code as read: the begin line's indent off, or what indent the
 * line has when it has less, and the escape undone.
 */
export function readSrcLine(line: string, indent: string): string {
  let cut = 0
  while (cut < indent.length && (line[cut] === ' ' || line[cut] === '\t')) cut += 1
  return unescapeSrcLine(line.slice(cut))
}

/**
 * The lines a code block is written as, `#+begin_src` and `#+end_src`
 * included. Empty code has no lines between them; a code ending in a newline
 * ends in a blank line, so the code reads back as it was.
 */
export function srcBlockLines(code: string, header: string | null | undefined): string[] {
  const begin = header !== null && header !== undefined && header.trim() !== '' ? `#+begin_src ${header.trim()}` : '#+begin_src'
  const body = code === '' ? [] : code.split('\n').map(escapeSrcLine)
  return [begin, ...body, '#+end_src']
}
