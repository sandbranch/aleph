// Inline code in a heading's text (C2, docs/plans/code-and-type.md).
//
// The file holds Org's own markup, `~code~`, or `=verbatim=` when Emacs wrote
// it, so Emacs shows code where Aleph does. A span is found by Org's rule
// (`org-emphasis-regexp-components`, as `uniorg-parse` ports it): a marker
// after whitespace, the start or one of `-('"{`, no whitespace just inside
// either marker, and a closing marker before whitespace, the end or one of
// `-.,:!?;'")}[`, the first one that fits. A zero-width space counts as
// whitespace, as it does in Emacs, which makes it Org's escape: between a
// span and a letter beside it, or just inside a marker that should stay text.
//
// A pair of backticks reads as code too: rows typed before C2 hold them
// literally, and they are how the editor marks code (its hidden marks).
//
// Links are not this module's: callers find them first and hand over the
// stretches between them (`from`, `to`), so code never spans a link. The
// characters around a stretch still count, as Org sees them.

/** Org's two inline code markers. */
export type OrgCodeMark = '~' | '='

/** A stretch of a heading's text, as the editor and the renderers hold it. */
export type InlinePiece =
  | { kind: 'text'; text: string; em?: readonly Emphasis[] }
  | { kind: 'code'; text: string; mark: OrgCodeMark; em?: readonly Emphasis[] }
  /** Written as given and never read for code: a link, in its Org syntax. */
  | { kind: 'raw'; text: string; em?: readonly Emphasis[] }
  /** A formula in a sentence, written `{=body}` (FX5, docs/plans/fx5-formulas-in-a-sentence.md): the body in its stored form. */
  | { kind: 'formula'; body: string; em?: readonly Emphasis[] }

/**
 * Org's emphasis (E1, docs/plans/inline-emphasis.md), in the order the
 * writer nests it: `*bold*`, `/italic/`, `_underline_`, `+strike+`, and
 * Obsidian's `==highlight==` (docs/plans/selection-toolbar.md), which Org
 * reads as verbatim and so nests innermost.
 */
export type Emphasis = 'bold' | 'italic' | 'underline' | 'strike' | 'highlight'

/** A span the scanner found; `start` and `end` take in both markers. */
export interface CodeSpan {
  start: number
  end: number
  mark: OrgCodeMark | '`'
}

export const ZWSP = '\u200b'
export const ZWSP_RE = /\u200b/gu

export const isSpace = (c: string | undefined): boolean => c !== undefined && (c === ZWSP || /\s/u.test(c))
// `uniorg-parse`'s components: Org's defaults with the dashes and curly quotes.
const PRE = new Set(Array.from(`-–—('’"“”{`))
const POST = new Set(Array.from(`-–—.,:!?;'’"“”)}[`))
/** Org's rule: a character an opening marker may follow (the start counts). */
export const isPre = (c: string | undefined): boolean => c === undefined || isSpace(c) || PRE.has(c)
/** Org's rule: a character a closing marker may precede (the end counts). */
export const isPost = (c: string | undefined): boolean => c === undefined || isSpace(c) || POST.has(c)

/** Whether Org's rule lets a span open at `s[i]`, ending before `to`. */
const opensAt = (s: string, i: number, to: number): boolean => isPre(s[i - 1]) && i + 1 < to && !isSpace(s[i + 1])

/** The first place from `at`, before `to`, where `mark` closes by Org's rule; `to` when none. */
function closingFrom(s: string, mark: string, at: number, to: number): number {
  let j = at
  while (j < to && (s[j] !== mark || isSpace(s[j - 1]) || !isPost(s[j + 1]))) j++
  return j
}

/**
 * The span Org's rule opens at `i` with code's marker there, ending before
 * `to`, asked at places from left to right in one stretch; null when none
 * opens there. Where each marker last closed is kept, so a run of openers that
 * never close reads the stretch once (#2024).
 */
function codeSpansAt(s: string, to: number): (i: number, mark: OrgCodeMark) => CodeSpan | null {
  const closes: Record<OrgCodeMark, number> = { '~': -1, '=': -1 }
  return (i, mark) => {
    if (!opensAt(s, i, to)) return null
    if (closes[mark] < i + 2) closes[mark] = closingFrom(s, mark, i + 2, to)
    const j = closes[mark]
    return j < to ? { start: i, end: j + 1, mark } : null
  }
}

function backtickSpanAt(s: string, i: number, to: number): CodeSpan | null {
  const j = s.indexOf('`', i + 1)
  if (j < 0 || j >= to || j === i + 1) return null
  if (isSpace(s[i + 1]) || isSpace(s[j - 1])) return null
  return { start: i, end: j + 1, mark: '`' }
}

/** The code spans in `s` between `from` and `to`, left to right. */
export function findCodeSpans(s: string, from = 0, to = s.length): CodeSpan[] {
  const spans: CodeSpan[] = []
  const codeAt = codeSpansAt(s, to)
  let i = from
  while (i < to) {
    const c = s[i]
    const span = c === '`' ? backtickSpanAt(s, i, to) : c === '~' || c === '=' ? codeAt(i, c) : null
    if (span) {
      spans.push(span)
      i = span.end
    } else {
      i++
    }
  }
  return spans
}

/**
 * The backtick pairs in `s`, Org's markers left as text: how the editor
 * reads what is typed (C2). Typed `~x~` stays text, and the writer escapes
 * it so Emacs reads it as text too.
 */
export function findBacktickSpans(s: string): CodeSpan[] {
  const spans: CodeSpan[] = []
  let i = 0
  while (i < s.length) {
    const span = s[i] === '`' ? backtickSpanAt(s, i, s.length) : null
    if (span) {
      spans.push(span)
      i = span.end
    } else {
      i++
    }
  }
  return spans
}

/**
 * The stretch of `s` between `from` and `to` as text and code, as the
 * editor shows it. The zero-width spaces are the writer's escapes, and go.
 */
export function readInline(s: string, from = 0, to = s.length): Array<Extract<InlinePiece, { kind: 'text' | 'code' }>> {
  const out: Array<Extract<InlinePiece, { kind: 'text' | 'code' }>> = []
  const text = (a: number, b: number) => {
    const t = s.slice(a, b).replace(ZWSP_RE, '')
    if (t !== '') out.push({ kind: 'text', text: t })
  }
  let at = from
  for (const span of findCodeSpans(s, from, to)) {
    text(at, span.start)
    const body = s.slice(span.start + 1, span.end - 1).replace(ZWSP_RE, '')
    out.push({ kind: 'code', text: body, mark: span.mark === '=' ? '=' : '~' })
    at = span.end
  }
  text(at, to)
  return out
}


/**
 * A code span's text, with Org's escapes where the text would end it early
 * or read as a link, or as a formula in a sentence (FX5 2.4: a zero-width
 * space between `{` and `=`). A marker that closes is one after a non-space
 * and before a closing character; a zero-width space before it is a space,
 * so it can't. That space can make the marker before it close (`b~~[`), so
 * the walk goes back to it.
 */
export function escapeCodeBody(body: string, mark: OrgCodeMark): string {
  const b = body.replaceAll('[[', `[${ZWSP}[`).replaceAll('{=', `{${ZWSP}=`)
  // Whether the marker at `i` closes the code: a non-space before it, and a closing character or a space after it.
  const spaced = new Set<number>()
  const closes = (i: number) => !spaced.has(i) && b[i] === mark && !isSpace(b[i - 1]) && (spaced.has(i + 1) || isPost(b[i + 1] ?? mark))
  // The first of the body has no marker before it but the code's own, so no space helps it.
  for (let i = 1; i < b.length; i++) {
    if (!closes(i)) continue
    spaced.add(i)
    // The marker before this one may close now: read it again.
    i = Math.max(0, i - 2)
  }
  let out = ''
  let at = 0
  for (const place of [...spaced].sort((x, y) => x - y)) {
    out += b.slice(at, place) + ZWSP
    at = place
  }
  return out + b.slice(at)
}

/** `text` with its backtick pairs as code: the editor's rule for what is typed. */
export function backtickPieces(text: string): Array<Extract<InlinePiece, { kind: 'text' | 'code' }>> {
  const out: Array<Extract<InlinePiece, { kind: 'text' | 'code' }>> = []
  let at = 0
  for (const span of findBacktickSpans(text)) {
    if (span.start > at) out.push({ kind: 'text', text: text.slice(at, span.start) })
    out.push({ kind: 'code', text: text.slice(span.start + 1, span.end - 1), mark: '~' })
    at = span.end
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) })
  return out
}
