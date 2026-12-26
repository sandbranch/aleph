// A formula in a sentence (FX5, docs/plans/fx5-formulas-in-a-sentence.md): a
// row's text holds `{=` + the formula's body + `}`, the body in FX2's stored
// form with no name and no `=` of its own. The scanner that finds one is
// `readInlineFormulaAt` (`link-spans.ts`, which needs it and which this
// module imports). Here: the formula as plain text, the body a cell's key is
// made from, and the escapes that let Emacs read the heading as Aleph does.
//
// The escapes (2.5). Org reads markup by one rule (`org-code.ts`) and knows
// nothing of `{=…}`, so a marker in a formula can open a span, or close one
// opened before it: `{=2 *3* 4}` holds a bold `3`, and `say =b {=[[id:a][L]]}`
// is verbatim up to the formula's `=`, which leaves the link unfollowable. A
// zero-width space beside the marker stops it, as it does in Emacs. Org also
// reads `2^3` and `x_2` as a superscript and a subscript: a space after the
// `^` or the `_` stops that. The reader drops every one from a body (2.6)
// before anything parses it, so an escape changes no value, even one that
// sits inside a name (`x_2`).

import { inlineFormulaSpans, linkEndAt } from '../link-spans.js'
import { isPost, isPre, isSpace, ZWSP, ZWSP_RE } from '../org-code.js'
import { present } from '../present'
import { firstFrom, LinkScan } from '../text-scan.js'
import type { FormulaOptions } from '../types/formula.js'
import { canonicalFormula, displayFormula } from './canonical.js'
import { withoutEscapes } from './stored.js'

/** `body` with each stretch outside its links through `text`, and each link, as written, through `link`. */
function mapBody(body: string, text: (stretch: string) => string, link: (written: string) => string): string {
  let out = ''
  let at = 0
  const scan = new LinkScan(body)
  let i = body.indexOf('[[')
  while (i >= 0) {
    const end = linkEndAt(body, i, scan)
    if (end === null) {
      i = body.indexOf('[[', i + 1)
      continue
    }
    out += text(body.slice(at, i)) + link(body.slice(i, end))
    at = end
    i = body.indexOf('[[', end)
  }
  return out + text(body.slice(at))
}

const withoutSpaces = (stretch: string): string => stretch.replace(ZWSP_RE, '')

/**
 * A formula in a sentence as plain text (2.8): `{=`, the body with each link
 * as its label and no zero-width space, and `}`. `flatten` gives a link, as
 * written, as its label. Labels, crumbs, pills, the Graph and the search
 * words read this, and never a value.
 */
export function plainInlineFormula(body: string, flatten: (link: string) => string): string {
  return `{=${mapBody(body, withoutSpaces, flatten)}}`
}

/** An id or file link without its label, `[[id:x]]`; a web link as written. */
function withoutLabel(link: string): string {
  const mid = link.indexOf(']')
  return link.startsWith('[[http') || link[mid + 1] !== '[' ? link : `${link.slice(0, mid + 1)}]`
}

/**
 * The body a cell's key is made from (2.12): no zero-width space, and each
 * link without its label, so an escape or a linked node's new name leaves
 * the key as it was.
 */
export function bareInlineBody(body: string): string {
  return mapBody(body, withoutSpaces, withoutLabel)
}

// --- the escapes -------------------------------------------------------------------

/** Org's markers, code's and emphasis's, each of which opens a span by the one rule. */
const MARKERS = new Set(['=', '~', '*', '/', '+', '_'])
/** Code and verbatim: what they hold is read as characters, and never for markup. */
const isRaw = (mark: string): boolean => mark === '=' || mark === '~'

/** A span by the places of its opening marker and of its closing marker's last character. */
interface Span {
  open: number
  close: number
}

type Spans = ReadonlyArray<readonly [number, number]>

/** The end of the span of `spans`, in order and apart, that holds `i`, or -1. */
function endOver(spans: Spans, i: number): number {
  let low = 0
  let high = spans.length
  while (low < high) {
    const mid = (low + high) >>> 1
    if (present(spans[mid])[0] <= i) low = mid + 1
    else high = mid
  }
  const span = spans[low - 1]
  return span !== undefined && i < span[1] ? span[1] : -1
}

const sameSpan = (a: Span, b: Span): boolean => a.open === b.open && a.close === b.close

/**
 * A text and how it is read. `atoms` are kept whole: no marker inside one
 * opens or closes a span. `covering` gives the end of the one that holds a
 * place, or -1. `aleph` picks the reader. Emacs's (false) runs code
 * over an atom, since it reads a link inside verbatim as characters. Aleph's
 * (true, the rule of `org-inline.ts`) ends code before the next atom, and
 * reads `==highlight==` and a pair of backticks, which Emacs takes for text.
 */
interface Reading {
  s: string
  covering: (i: number) => number
  aleph: boolean
  /** Where each marker closes, listed at its first opener, and the places an atom holds. */
  closers: Map<string, number[]>
  covered: number[] | null
}

/** A stretch of the text, `[from, to)`: the whole of it, or what an emphasis holds (`nested`), whose edges count as a line's. */
interface Stretch {
  from: number
  to: number
  nested: boolean
}

/** Whether the marker at `i`, `width` long, opens in `within`: after what may come before a span, and before a character that is no space. */
function opensAt(s: string, i: number, within: Stretch, width: number): boolean {
  if (!(within.nested && i === within.from) && !isPre(s[i - 1])) return false
  return i + width < within.to && !isSpace(s[i + width])
}

/** Whether the marker `mark`, `width` long, closes at `j` in `within`: after a character that is no space, and before what may follow a span. */
function closesAt(s: string, j: number, within: Stretch, mark: string): boolean {
  const width = mark.length
  if (!s.startsWith(mark, j) || isSpace(s[j - 1])) return false
  return (within.nested && j + width === within.to) || isPost(s[j + width])
}

/** The places of `r` outside every atom where `mark` closes, by what stands around it. */
function closersOf(r: Reading, mark: string): number[] {
  let places = r.closers.get(mark)
  if (places === undefined) {
    const anywhere: Stretch = { from: 0, to: r.s.length, nested: false }
    places = []
    for (let j = r.s.indexOf(mark); j >= 0; j = r.s.indexOf(mark, j + 1)) if (r.covering(j) < 0 && closesAt(r.s, j, anywhere, mark)) places.push(j)
    r.closers.set(mark, places)
  }
  return places
}

/** The first place at or after `from` that an atom holds. */
function coveredFrom(r: Reading, from: number): number {
  if (r.covered === null) {
    r.covered = []
    for (let i = 0; i < r.s.length; i++) if (r.covering(i) >= 0) r.covered.push(i)
  }
  return r.covered[firstFrom(r.covered, from)] ?? Infinity
}

/** The last character of the marker that closes the span `mark` opens at `i` in `within`; -1 when none opens there. */
function closeOf(r: Reading, i: number, within: Stretch, mark: string): number {
  const width = mark.length
  if (!opensAt(r.s, i, within, width)) return -1
  const at = i + width + 1
  // Code, as Aleph reads it, ends before the next atom.
  const before = r.aleph && isRaw(mark) ? coveredFrom(r, at) : Infinity
  const places = closersOf(r, mark)
  const found = places[firstFrom(places, at)]
  if (found !== undefined && found + width <= within.to) return found < before ? found + width - 1 : -1
  // An emphasis's contents end as a line does, whatever follows them.
  const last = within.to - width
  const ends = within.nested && last >= at && last < before && r.covering(last) < 0 && closesAt(r.s, last, within, mark)
  return ends ? last + width - 1 : -1
}

/** The backtick that closes the code the one at `i` opens, as Aleph reads a pair; -1 when none does. */
function backtickOf(r: Reading, i: number, to: number): number {
  const { s } = r
  const j = s.indexOf('`', i + 1)
  if (j < 0 || j >= to || j === i + 1 || isSpace(s[i + 1]) || isSpace(s[j - 1])) return -1
  return coveredFrom(r, i + 1) < j ? -1 : j
}

/** The span that opens at `i` in `within`: where it closes, and the stretch read inside it, null for code; null when none opens. */
function spanAt(r: Reading, i: number, within: Stretch): { close: number; inner: Stretch | null } | null {
  const { s, aleph } = r
  const mark = s.charAt(i)
  if (aleph && mark === '=' && s[i + 1] === '=') {
    const close = closeOf(r, i, within, '==')
    if (close >= 0) return { close, inner: { from: i + 2, to: close - 1, nested: true } }
  }
  if (aleph && mark === '`') {
    const close = backtickOf(r, i, within.to)
    return close < 0 ? null : { close, inner: null }
  }
  const close = MARKERS.has(mark) ? closeOf(r, i, within, mark) : -1
  if (close < 0) return null
  return { close, inner: isRaw(mark) ? null : { from: i + 1, to: close, nested: true } }
}

/**
 * The spans Org's rule finds in `s`, in reading order, with atoms kept whole.
 * Emphasis is read for what it holds; code and verbatim are not. The stretches
 * inside stretches are on a list, so no depth of them runs the engine's out.
 */
function spansOf(s: string, covering: (i: number) => number, aleph: boolean): Span[] {
  const r: Reading = { s, covering, aleph, closers: new Map(), covered: null }
  const found: Span[] = []
  const open: Array<Stretch & { i: number }> = [{ from: 0, to: s.length, nested: false, i: 0 }]
  for (let st = open[open.length - 1]; st !== undefined; st = open[open.length - 1]) {
    const i = st.i
    if (i >= st.to) {
      open.pop()
      continue
    }
    const over = covering(i)
    const span = over < 0 ? spanAt(r, i, st) : null
    if (over >= 0) st.i = over
    else if (span === null) st.i++
    else {
      found.push({ open: i, close: span.close })
      st.i = span.close + 1
      if (span.inner !== null) open.push({ ...span.inner, i: span.inner.from })
    }
  }
  return found
}

/** The id, file and web links of `s`, each `[start, end)`. */
function linksOf(s: string): Array<[number, number]> {
  const links: Array<[number, number]> = []
  const scan = new LinkScan(s)
  let i = s.indexOf('[[')
  while (i >= 0) {
    const end = linkEndAt(s, i, scan)
    if (end !== null) links.push([i, end])
    i = s.indexOf('[[', end ?? i + 1)
  }
  return links
}

/** What Aleph reads in `s`: its spans, with links and formulas kept whole. */
function alephSpans(s: string): Span[] {
  const links = linksOf(s)
  const formulas = inlineFormulaSpans(s)
  // A link inside a formula is stepped over first, and the formula after it.
  const covering = (i: number) => {
    const link = endOver(links, i)
    return link >= 0 ? link : endOver(formulas, i)
  }
  return spansOf(s, covering, true)
}

/** What Org takes after `^` or `_` for a superscript or a subscript (`org-match-substring-regexp`); a brace or a parenthesis counts without its pair. */
const SCRIPT = /[*{(]|[+-]?[\p{L}\p{N}.,\\]*[\p{L}\p{N}]/uy

/** Whether Org reads `s[i]`, a `^` or a `_` after a character that is no space, as a superscript's or a subscript's mark. */
function opensScript(s: string, i: number): boolean {
  const c = s[i]
  if ((c !== '^' && c !== '_') || i === 0 || /\s/u.test(s.charAt(i - 1))) return false
  SCRIPT.lastIndex = i + 1
  return SCRIPT.test(s)
}

/** The place of the bracket that closes the `{` or `(` at each place, counting its own kind; the place itself for any other character or with no pair. */
function groupEnds(s: string): (i: number) => number {
  const ends = new Map<number, number>()
  const braces: number[] = []
  const parentheses: number[] = []
  for (let j = 0; j < s.length; j++) {
    const c = s[j]
    if (c === '{') braces.push(j)
    else if (c === '(') parentheses.push(j)
    else if (c === '}' || c === ')') {
      const opened = (c === '}' ? braces : parentheses).pop()
      if (opened !== undefined) ends.set(opened, j)
    }
  }
  return (i) => ends.get(i) ?? i
}

/** Where a zero-width space would go, and the span or the mark it is for. */
interface Escape {
  at: number
  open: number
  close: number
}

/**
 * A span Emacs finds that opens or closes inside a formula, which Aleph
 * reads whole, with the space that stops it; null when none is left.
 */
function spanEscape(s: string, emacs: readonly Span[], formulas: Spans, isLeft: (sp: Span) => boolean): Escape | null {
  for (const sp of emacs) {
    if (isLeft(sp)) continue
    const { open, close } = sp
    if (endOver(formulas, open) >= 0) return { at: open + 1, open, close }
    if (endOver(formulas, close) < 0) continue
    // A closing `=` right after `{`, `<` or `>` takes no space before it: the
    // formula would start there no longer, or the operator would split. The
    // opening marker, outside every formula, takes it.
    const atOpening = s[close] === '=' && '{<>'.includes(s.charAt(close - 1))
    return { at: atOpening ? open + 1 : close, open, close }
  }
  return null
}

/** How Emacs reads a text: its links, its formulas' places, and the spans its rule finds. */
interface EmacsReading {
  links: Spans
  formulas: Spans
  spans: readonly Span[]
}

/** What a text's script marks are looked up in: its code and verbatim, its spans' openers and its brackets' pairs. */
interface ScriptMarks {
  raw: Spans
  opened: ReadonlySet<number>
  groupEnd: (i: number) => number
}

/**
 * Whether the `^` or `_` at `i` is one Org reads as a superscript's or a
 * subscript's mark in a formula, or with a formula in its braces or
 * parentheses. Code and verbatim hold none, and a `_` that opens an
 * underline is that.
 */
function isScriptMark(s: string, i: number, emacs: EmacsReading, marks: ScriptMarks): boolean {
  const { raw, opened, groupEnd } = marks
  if (!opensScript(s, i) || endOver(raw, i) >= 0 || opened.has(i)) return false
  return endOver(emacs.formulas, i) >= 0 || endOver(emacs.formulas, groupEnd(i + 1)) >= 0
}

/** The next superscript or subscript Org would read from a formula, with the space after its mark that stops it; null when none is left. */
function scriptEscape(s: string, emacs: EmacsReading, isLeft: (sp: Span) => boolean): Escape | null {
  const raw: Spans = emacs.spans.filter((sp) => isRaw(s.charAt(sp.open))).map((sp) => [sp.open, sp.close + 1] as const)
  const marks: ScriptMarks = { raw, opened: new Set(emacs.spans.map((sp) => sp.open)), groupEnd: groupEnds(s) }
  for (let i = 1; i < s.length; i++) {
    const over = endOver(emacs.links, i)
    if (over >= 0) i = over - 1
    else if (isScriptMark(s, i, emacs, marks) && !isLeft({ open: i + 1, close: i + 1 })) return { at: i + 1, open: i + 1, close: i + 1 }
  }
  return null
}

/**
 * The next place where Emacs reads `s` otherwise than Aleph, with the
 * zero-width space that settles it; null when none is left. `left` holds
 * the ones no space settles.
 */
function nextEscape(s: string, left: readonly Span[]): Escape | null {
  const links = linksOf(s)
  const formulas = inlineFormulaSpans(s)
  const spans = spansOf(s, (i) => endOver(links, i), false)
  const isLeft = (sp: Span) => left.some((l) => sameSpan(l, sp))
  return spanEscape(s, spans, formulas, isLeft) ?? scriptEscape(s, { links, formulas, spans }, isLeft)
}

const spaceAt = (s: string, at: number): string => s.slice(0, at) + ZWSP + s.slice(at)
const movedBy = (spans: readonly Span[], at: number): Span[] =>
  spans.map((sp) => ({ open: sp.open >= at ? sp.open + 1 : sp.open, close: sp.close >= at ? sp.close + 1 : sp.close }))

/**
 * `s` with a zero-width space at `at`, and one more after each marker the
 * first lets open (a space after a marker lets the next one open, and one
 * before `{` lets the marker before it close), until Aleph reads `meant`
 * and nothing else. Null when no such text is reached: the space would
 * change what Aleph reads.
 */
function escaped(s: string, at: number, meant: readonly Span[]): { text: string; meant: Span[] } | null {
  let text = spaceAt(s, at)
  let kept = movedBy(meant, at)
  for (let guard = s.length; guard >= 0; guard--) {
    const read = alephSpans(text)
    const made = read.find((r) => !kept.some((m) => sameSpan(m, r)))
    // A span made can hide one that was meant, until its own space is in.
    if (made === undefined) return kept.length === read.length ? { text, meant: kept } : null
    text = spaceAt(text, made.open + 1)
    kept = movedBy(kept, made.open + 1)
  }
  return null
}

/**
 * `content` with a zero-width space wherever Emacs would read markup that
 * starts or ends inside a formula in a sentence, or a superscript or a
 * subscript from one (2.5). Emacs then reads each formula as text with its
 * links followable, and Aleph reads the text as it did: a space that would
 * change Aleph's reading is left out, and Emacs keeps its own there. A text
 * holding no formula comes back as it is.
 */
export function escapeInlineFormulas(content: string): string {
  if (inlineFormulaSpans(content).length === 0) return content
  let out = content
  let meant = alephSpans(content)
  let left: Span[] = []
  for (let guard = content.length; ; guard--) {
    const next = nextEscape(out, left)
    if (next === null) return out
    if (guard <= 0) throw new Error('escapeInlineFormulas: the escapes do not settle')
    const settled = escaped(out, next.at, meant)
    if (settled === null) {
      left.push({ open: next.open, close: next.close })
      continue
    }
    // What a space settles further on moves with the text before it.
    left = left.map((l) => mapPlace(out, settled.text, l))
    out = settled.text
    meant = settled.meant
  }
}

/** `span`, a place in `before`, as its place in `after`, which is `before` with zero-width spaces added. */
function mapPlace(before: string, after: string, span: Span): Span {
  const at = (i: number): number => {
    let k = 0
    for (let n = 0; n <= i; n++, k++) while (after[k] !== before[n]) k++
    return k - 1
  }
  return { open: at(span.open), close: at(span.close) }
}

// --- the stored form of a body -----------------------------------------------------

/**
 * A body typed at the workspace's marks, as the file keeps it (2.1): FX2's
 * stored form, names in capitals, `;` between arguments and a point in
 * numbers, spacing as typed, with no escape. A body already stored comes
 * back as it is. The row's text is stored by `storedInlineText` (`row-text.ts`).
 */
export function storedInlineBody(shown: string, options: FormulaOptions): string {
  return canonicalFormula(`=${withoutEscapes(shown)}`, options).slice(1)
}

/** A stored body as its editor shows it: the workspace's separator and decimal mark, no escape. */
export function shownInlineBody(stored: string, options: FormulaOptions): string {
  return withoutEscapes(displayFormula(`=${stored}`, options)).slice(1)
}
