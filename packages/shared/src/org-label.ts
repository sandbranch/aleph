// Org link labels. A label is plain text, written so that Org and every
// reader here read it as the text it is, with a zero-width space as its one
// escape, as Org itself uses it (`org-link-make-string`, and the manual's
// "Escape Character"):
//
// - Brackets: one breaks every `]]` inside a label and follows a trailing
//   `]`. Without it `[[id:W][Q1 [draft]]]` ends at its first `]]`, in Emacs as
//   in every scanner here, and the last `]` spills out of the link. Every
//   `[[` inside is broken too, which Org doesn't need: the scanners here
//   count a `[[id:` in a label as a nested link, so a label showing a link's
//   syntax as text (a title with `~[[id:\u2026][X]]~` in code) would run past
//   its own `]]`. docs/plans/link-label-escaping.md.
// - Markup (backlog #1836): a label is read for Org's emphasis and code, so
//   one typed in Emacs as `a *bold* word` reads as its words (C2, E1). A
//   label whose characters only look like markup (`a *starred* word`, a
//   formula's `=IF(x="203";1;0)`) takes one just inside each marker where a
//   span would open, by Org's rule (`org-code.ts`, and the backslash Org 9.8.7
//   also lets a closing marker precede) and by Aleph's reader, which reads a
//   pair of backticks as code too. Org counts the space as whitespace, and no
//   span opens on whitespace.
// - A zero-width space the label holds itself is written twice, so the
//   reader takes out exactly the ones the writer put in: a pair reads as one,
//   and one alone as nothing.
//
// Content holds the escaped label; every reader unescapes it.

import { isPost, isPre, isSpace, ZWSP } from './org-code.js'

/** The markers Org's rule opens a span at: emphasis's and code's. */
const MARKERS = new Set(['*', '/', '_', '+', '=', '~'])

/** A label as it goes between `][` and `]]`. */
export function escapeOrgLabel(label: string): string {
  return breakMarkup(label.replaceAll(ZWSP, ZWSP + ZWSP))
    .replace(/\[(?=\[)/gu, `[${ZWSP}`)
    .replace(/\](?=\])/gu, `]${ZWSP}`)
    .replace(/\]$/u, `]${ZWSP}`)
}

/** The label `escapeOrgLabel` was given. */
export function unescapeOrgLabel(label: string): string {
  return label.replace(/\u200B\u200B?/gu, (z) => (z.length === 2 ? ZWSP : ''))
}

/**
 * `text` with a zero-width space just inside each marker where a span would
 * open, left to right: a space can let the marker after it open, which the
 * walk then reaches. A marker once followed by one opens nothing again.
 */
function breakMarkup(text: string): string {
  let out = text
  for (let i = 0; i < out.length; i++) {
    if (opensAt(out, i)) out = out.slice(0, i + 1) + ZWSP + out.slice(i + 1)
  }
  return out
}

/** Whether a span would open at `s[i]`, by Org's rule or by Aleph's reader's backticks. */
function opensAt(s: string, i: number): boolean {
  const c = s.charAt(i)
  if (c === '`') {
    const j = s.indexOf('`', i + 1)
    return j > i + 1 && !isSpace(s[i + 1]) && !isSpace(s[j - 1])
  }
  if (!MARKERS.has(c) || !isPre(s[i - 1]) || i + 1 >= s.length || isSpace(s[i + 1])) return false
  for (let j = i + 2; j < s.length; j++) {
    if (s[j] === c && !isSpace(s[j - 1]) && (isPost(s[j + 1]) || s[j + 1] === '\\')) return true
  }
  return false
}

/**
 * Where the label that starts at `from` ends: the index of the `]]` that closes its
 * link, counting the links inside the label so the outer one's is taken. -1 when
 * the label never closes.
 */
export function closingOfLabel(content: string, from: number): number {
  let depth = 1
  let j = from
  while (j < content.length) {
    if (content.startsWith('[[id:', j) || content.startsWith('[[file:', j)) {
      depth++
      j += 5
    } else if (content[j] === ']' && content[j + 1] === ']') {
      if (depth === 1) return j
      depth--
      j += 2
    } else {
      j++
    }
  }
  return -1
}

/** `[[id:ID][LABEL]]` (or `[[ref:…]]`), the label escaped. */
export function formatOrgLink(id: string, label: string, scheme: 'id' | 'ref' = 'id'): string {
  return `[[${scheme}:${id}][${escapeOrgLabel(label)}]]`
}
