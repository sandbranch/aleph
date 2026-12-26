// A heading's inline markup (E1, docs/plans/inline-emphasis.md), on top of
// C2's inline code (./org-code.ts): Org's emphasis, `*bold*`, `/italic/`,
// `_underline_` and `+strike+`, nested as Org nests them, around links and
// code as Org allows; and highlight, Obsidian's `==text==`
// (docs/plans/selection-toolbar.md), by the same rule with a two-character
// marker, read ahead of C2's `=code=`.
//
// Org's rule (checked in Org 9.8.7): a marker after whitespace, the start or
// one of `-('"{`, no whitespace just inside either marker, a closing marker
// before whitespace, the end or one of `-.,:!?;'")}[`, the first one that
// fits. Inside an emphasis, its contents' edges count as the start and the
// end, so `*/x/*` is bold holding italic. A zero-width space counts as
// whitespace, which makes it Org's escape.
//
// The model is flat: every character, code span and link carries the set of
// styles on it (`InlinePiece.em`). The reader flattens Org's nesting into
// it; the writer makes the nesting back, escaping wherever Org's rule would
// read the text otherwise, and checks its output with the reader.
//
// Links are found by the callers, who hand them in as atoms: kept whole,
// never read for markup, and seen from outside as their brackets. A formula
// in a sentence, `{=…}`, is an atom too (FX5,
// docs/plans/fx5-formulas-in-a-sentence.md), and the writer ends with the
// escapes that make Emacs read it as text (`formula/inline.ts`).
//
// Where each marker may close is listed once a reading (`Places`), so a long
// run of openers that never close costs its length (#2022). The spans
// inside spans are read from a stack of their own, so no depth of them runs
// the engine's out (#2023).

import { ZWSP, ZWSP_RE, backtickPieces, escapeCodeBody, isPost, isPre, isSpace, type Emphasis, type InlinePiece, type OrgCodeMark } from './org-code.js'
import { escapeInlineFormulas, storedInlineBody } from './formula/inline.js'
import { withoutEscapes } from './formula/stored.js'
import { inlineFormulaSpans, readInlineFormulaAt, strayFormulas } from './link-spans.js'
import { Places, type Atom } from './org-inline-places.js'
import { present } from './present'
import { firstFrom } from './text-scan.js'
import type { FormulaOptions } from './types/formula.js'

/**
 * The styles, in the order the writer nests them, outermost first. Org reads
 * `==x==` as verbatim, which shows nothing inside it as markup, so highlight
 * goes innermost: `*==x==*` is bold to Emacs.
 */
export const EMPHASES: readonly Emphasis[] = ['bold', 'italic', 'underline', 'strike', 'highlight']
const MARK: Record<Emphasis, string> = { bold: '*', italic: '/', underline: '_', strike: '+', highlight: '==' }
/** The one-character markers; `=` is code's, and `==` highlight's. */
const BY_MARK: Record<string, Emphasis> = { '*': 'bold', '/': 'italic', _: 'underline', '+': 'strike' }

/** `em` in the writer's order, each style once. */
export function sortEmphasis(em: Iterable<Emphasis> | undefined): Emphasis[] {
  const set = new Set(em ?? [])
  return EMPHASES.filter((e) => set.has(e))
}

/** A key that two equal sets of styles share. */
export function emphasisKey(em: Iterable<Emphasis> | undefined): string {
  return sortEmphasis(em).join(' ')
}

/** A heading's text as the reader takes it: text, and links kept whole. */
export type InlineSegment = { kind: 'text'; text: string } | { kind: 'atom'; text: string }

/** What the reader finds; an atom by its segment's index. */
export type StyledPiece =
  | { kind: 'text'; text: string; em: Emphasis[] }
  | { kind: 'code'; text: string; mark: OrgCodeMark; em: Emphasis[] }
  | { kind: 'atom'; index: number; em: Emphasis[] }

/** A span the scanner found, both markers taken in. */
interface Span {
  start: number
  end: number
  mark: string
}

/** A stretch being read, `i` its next place: the whole reading's, or what a span holds (`nested`), whose edges count as a line's. */
interface Stretch {
  i: number
  from: number
  to: number
  em: Emphasis[]
  nested: boolean
  /** The marker of the span whose contents these are, or none. */
  mark: string
}

/** Whether a span may open at `i` in `st`: an emphasis's contents start as a line does. */
const opensAt = (r: Places, st: Stretch, i: number): boolean => (st.nested && i === st.from) || r.preAt(i)

/** The span `mark` opens at `i`, closing from `at` as `Places.close` finds it; its end is kept when none does. */
function closedBy(r: Places, mark: string, i: number, within: { at: number; end: number; edge: boolean }): Span | null {
  const { at, end, edge } = within
  const j = r.close(mark, at, end, edge)
  if (j >= 0) return { start: i, end: j + mark.length, mark }
  r.failed(mark, i, end)
  return null
}

/** The code that opens at `i`: `~…~`, `=…=` or a backtick pair, ending before the next atom. */
function codeAt(r: Places, st: Stretch, i: number): Span | null {
  const c = r.s.charAt(i)
  const limit = Math.min(st.to, r.nextAtom(i + 1))
  if (c === '`') {
    const j = r.backtick(i + 1)
    if (j < 0 || j >= limit || j === i + 1 || r.spaceAfter(i) || r.spaceBefore(j)) return null
    return { start: i, end: j + 1, mark: c }
  }
  if (!opensAt(r, st, i) || i + 1 >= limit || r.spaceAfter(i)) return null
  return closedBy(r, c, i, { at: i + 2, end: limit, edge: st.nested && limit === st.to })
}

/** Highlight, `==…==`: Org's rule with a two-character marker. */
function highlightAt(r: Places, st: Stretch, i: number): Span | null {
  if (!opensAt(r, st, i) || i + 2 >= st.to || r.spaceAfter(i + 1)) return null
  return closedBy(r, '==', i, { at: i + 3, end: st.to, edge: st.nested })
}

/** The emphasis that opens at `i` with its one-character marker. */
function emphasisAt(r: Places, st: Stretch, i: number): Span | null {
  if (!opensAt(r, st, i) || i + 1 >= st.to || r.spaceAfter(i)) return null
  return closedBy(r, r.s.charAt(i), i, { at: i + 2, end: st.to, edge: st.nested })
}

/** What opens at `i`: a span, with the style it gives what it holds, or with none for code; null when nothing does. */
function spanAt(r: Places, st: Stretch, i: number): { span: Span; style: Emphasis | null } | null {
  const c = r.s.charAt(i)
  if (c === '=' && r.s[i + 1] === '=' && !r.spacedAt(i + 1)) {
    const span = highlightAt(r, st, i)
    if (span !== null) return { span, style: 'highlight' }
  }
  if (c === '~' || c === '=' || c === '`') {
    const span = codeAt(r, st, i)
    return span === null ? null : { span, style: null }
  }
  const style = BY_MARK[c]
  const span = style === undefined ? null : emphasisAt(r, st, i)
  return span === null ? null : { span, style: present(style) }
}

/** What the writer asks of a reading of its own output: a space wherever a span opens that it didn't mean. */
interface Judge {
  /** The places of `s` a zero-width space goes before, added to as the reading goes. */
  spaced: Set<number>
  /** Where the space goes that stops `span`; null when the writer meant it. */
  stop: (span: Span) => number | null
}

/** The stretch of a text a reading takes; `nested` when its two ends count as a line's edges. */
interface Line {
  from?: number
  to?: number
  nested?: boolean
}

/** Read `s`, or the stretch of it `line` gives, with `atoms` kept whole. */
function scan(s: string, atoms: readonly Atom[], line: Line = {}, judge?: Judge): { pieces: StyledPiece[]; spans: Span[] } {
  const { from = 0, to = s.length, nested = false } = line
  const atomAt = new Map(atoms.map((a) => [a.start, a]))
  for (;;) {
    const read = readOnce(new Places(s, atoms, from, to, judge?.spaced), atomAt, { i: from, from, to, em: [], nested, mark: '' }, judge)
    if (read !== null) return read
  }
}

/** The pieces of one reading, and the text read so far in its innermost stretch, which every stretch puts out before another opens or it ends. */
class Pieces {
  readonly pieces: StyledPiece[] = []
  text = ''

  flush(em: Emphasis[]): void {
    const t = this.text.replace(ZWSP_RE, '')
    if (t !== '') this.pieces.push({ kind: 'text', text: t, em })
    this.text = ''
  }

  /** `piece` after the text in hand. */
  put(piece: StyledPiece): void {
    this.flush(piece.em)
    this.pieces.push(piece)
  }
}

/** The code `span` holds, as its piece. */
function codePiece(s: string, span: Span, em: Emphasis[]): StyledPiece {
  const body = s.slice(span.start + 1, span.end - 1).replace(ZWSP_RE, '')
  return { kind: 'code', text: body, mark: span.mark === '=' ? '=' : '~', em }
}

/** What `span`, an emphasis in `style`, holds, as a stretch to read. */
function inside(span: Span, style: Emphasis, em: readonly Emphasis[]): Stretch {
  const from = span.start + span.mark.length
  return { i: from, from, to: span.end - span.mark.length, em: sortEmphasis([...em, style]), nested: true, mark: span.mark }
}

/** One reading of `whole`; null when a space the judge put in changes what was read already. */
function readOnce(
  places: Places,
  atomAt: ReadonlyMap<number, Atom>,
  whole: Stretch,
  judge: Judge | undefined,
): { pieces: StyledPiece[]; spans: Span[] } | null {
  const { s } = places
  const out = new Pieces()
  const spans: Span[] = []

  const open: Stretch[] = [whole]
  for (let st = open[open.length - 1]; st !== undefined; st = open[open.length - 1]) {
    const i = st.i
    if (i >= st.to) {
      out.flush(st.em)
      open.pop()
      continue
    }
    const atom = atomAt.get(i)
    if (atom !== undefined) {
      out.put({ kind: 'atom', index: atom.index, em: st.em })
      st.i = atom.end
      continue
    }
    const found = spanAt(places, st, i)
    if (found === null) {
      out.text += s.charAt(i)
      st.i++
      continue
    }
    const { span, style } = found
    const space = judge?.stop(span) ?? null
    if (space !== null) {
      judge?.spaced.add(space)
      // Read again from this place, which the space has changed.
      if (places.take(space, open)) return null
      continue
    }
    spans.push(span)
    st.i = span.end
    if (style === null) out.put(codePiece(s, span, st.em))
    else {
      out.flush(st.em)
      open.push(inside(span, style, st.em))
    }
  }
  // Neighbours of one style read as one: `*a* *b*` and its spaces.
  return { pieces: joinNeighbours(out.pieces), spans }
}

/** The pieces with each run of text pieces of one style joined into one. */
function joinNeighbours(pieces: readonly StyledPiece[]): StyledPiece[] {
  const joined: StyledPiece[] = []
  for (const p of pieces) {
    const last = joined[joined.length - 1]
    if (p.kind === 'text' && last?.kind === 'text' && emphasisKey(last.em) === emphasisKey(p.em)) last.text += p.text
    else joined.push(p)
  }
  return joined
}

/** The text, code and links `segments` hold, each with its styles. */
export function readStyled(segments: readonly InlineSegment[]): StyledPiece[] {
  let s = ''
  const atoms: Atom[] = []
  segments.forEach((seg, index) => {
    if (seg.kind === 'atom') atoms.push({ start: s.length, end: s.length + seg.text.length, index })
    s += seg.text
  })
  return styledStretch(s, atoms, 0, s.length)
}

/** `readStyled` of the stretch of `s` from `from` to `to`, read as if it stood alone; its atoms' places are places in `s`. */
export function styledStretch(s: string, atoms: ReadonlyArray<{ start: number; end: number; index: number }>, from: number, to: number): StyledPiece[] {
  const settled = settleHighlight(scan(s, atoms, { from, to, nested: true }).pieces, (p) => p.kind === 'atom')
  // Spaces the highlight came back to read as one with their neighbours.
  return joinNeighbours(settled)
}

/** One piece of a gap: it takes the highlight when the gap is joined, and a link in a gap that is not joined loses it. */
function settleOne(p: { em?: readonly Emphasis[] }, join: boolean, linkOutside: boolean): void {
  const em = p.em ?? []
  if (join && !em.includes('highlight')) p.em = sortEmphasis([...em, 'highlight'])
  else if (!join && linkOutside && em.includes('highlight')) p.em = em.filter((e) => e !== 'highlight')
}

/**
 * Highlight around links (docs/plans/selection-toolbar.md). Org reads
 * `==…==` as verbatim, and a link inside it as text, so the writer leaves
 * links out of a highlight: `==see== [[id:x][Ana]] ==now==`. This puts them
 * back. A stretch of spaces and links, a link among them, between two
 * highlighted pieces takes the highlight; anywhere else its links lose it,
 * which the file couldn't hold. The reader and the editor both settle by it,
 * so what the editor shows is what the file reads back.
 */
export function settleHighlight<T extends { kind: string; em?: readonly Emphasis[] }>(pieces: readonly T[], isLink: (p: T) => boolean): T[] {
  const out = pieces.map((p) => ({ ...p }))
  const blank = (p: T) => p.kind === 'text' && (p as unknown as { text: string }).text.replace(ZWSP_RE, '').trim() === ''
  const gap = (p: T | undefined) => p !== undefined && (isLink(p) || blank(p))
  const lit = (p: T | undefined) => p?.em?.includes('highlight') === true
  let k = 0
  while (k < out.length) {
    if (!isLink(present(out[k]))) {
      k++
      continue
    }
    let a = k
    while (gap(out[a - 1])) a--
    let b = k
    while (gap(out[b + 1])) b++
    const join = lit(out[a - 1]) && lit(out[b + 1])
    for (let x = a; x <= b; x++) {
      const p = present(out[x])
      settleOne(p, join, !join && isLink(p))
    }
    k = b + 1
  }
  return out
}

/**
 * `s` from `from` to `to` as plain text: emphasis and code as their text,
 * with no markers, the characters around the stretch counting as Org sees
 * them.
 */
export function plainInline(s: string, from = 0, to = s.length): string {
  return scan(s, [], { from, to })
    .pieces.map((p) => (p.kind === 'atom' ? '' : p.text))
    .join('')
}

// --- the writer ------------------------------------------------------------------

type Unit =
  | { kind: 'char'; ch: string; em: Set<Emphasis> }
  | { kind: 'code'; text: string; mark: OrgCodeMark; em: Set<Emphasis> }
  /** A link as written, or with `formula` a formula in a sentence. */
  | { kind: 'raw'; text: string; em: Set<Emphasis>; formula?: true }

const blank = (u: Unit) => u.kind === 'char' && isSpace(u.ch)

/**
 * The styles code can carry in Org. A style's marker in the code's text,
 * after a non-space and before a closing character, closes the style there
 * (`+~a+-~+` is strike holding `~a`). The writer escapes it with a zero-width
 * space in front, which can make the character before it close a style, or
 * the code, in turn, and so on back. Just inside the code's own marker no
 * escape fits, since a space there ends the code: a style that would close
 * there goes (`+~+-~+` can't be written, so `+-` is written as code alone).
 */
export function codeStyles(text: string, mark: OrgCodeMark, em: Iterable<Emphasis>): Emphasis[] {
  let styles = sortEmphasis(em)
  const b = escapeCodeBody(text, mark)
  for (;;) {
    const dropped = closedInside(b, mark, styles)
    if (dropped === null) return styles
    styles = styles.filter((e) => e !== dropped)
  }
}

/**
 * The first style no escape keeps open over the code body `b`, or null. Each
 * marker that would close a style, or the code, takes a space before it,
 * which can make a marker just before close in turn, and so on back to the
 * body's start.
 */
function closedInside(b: string, mark: OrgCodeMark, styles: readonly Emphasis[]): Emphasis | null {
  const spaced = new Set<number>()
  // What stands after `b[end - 1]` lets a marker there close.
  const post = (end: number) => end < b.length && (spaced.has(end) || isPost(b[end]))
  const closing = (i: number): { e: Emphasis | null } | null => {
    // Before the body is the code's own marker, which is no space.
    if (spaced.has(i) || (i > 0 && isSpace(b[i - 1]))) return null
    const e = styles.find((style) => b.startsWith(MARK[style], i) && (MARK[style].length === 1 || !spaced.has(i + 1)) && post(i + MARK[style].length))
    if (e !== undefined) return { e }
    return i > 0 && b[i] === mark && post(i + 1) ? { e: null } : null
  }
  for (let i = 0; i < b.length; i++) {
    const found = closing(i)
    if (found === null) continue
    if (i === 0) return found.e
    spaced.add(i)
    // A marker one or two characters before may close now: read them again.
    i = Math.max(-1, i - 3)
  }
  return null
}

/**
 * The pieces as units, a character each, with Org's limits applied: a code
 * span's edge spaces go outside it, and so do an emphasis's (`* x*` isn't
 * bold), a style on nothing but spaces goes, and so does a style the code
 * under it can't carry (`codeStyles`).
 */
function unitsOf(pieces: readonly InlinePiece[]): Unit[] {
  const units = unitsFromPieces(pieces)
  for (const e of EMPHASES) trimEmphasis(units, e)
  return units
}

/** The pieces as units, a character each; a code span's edge spaces go outside it. */
function unitsFromPieces(pieces: readonly InlinePiece[]): Unit[] {
  const units: Unit[] = []
  const chars = (t: string, em: Set<Emphasis>) => {
    for (const ch of t.replace(ZWSP_RE, '')) units.push({ kind: 'char', ch, em: new Set(em) })
  }
  for (const p of pieces) {
    const em = new Set(p.em ?? [])
    if (p.kind === 'text') chars(p.text, em)
    else if (p.kind === 'raw') {
      // Org's verbatim would take a link for text: highlight stops at it,
      // and the reader joins the two sides again (`settleHighlight`).
      em.delete('highlight')
      if (p.text !== '') units.push({ kind: 'raw', text: p.text, em })
    } else if (p.kind === 'formula') {
      for (const u of formulaUnits(p.body, em)) units.push(u)
    } else {
      const t = p.text.replace(ZWSP_RE, '')
      const lead = t.slice(0, t.length - t.trimStart().length)
      const body = t.slice(lead.length).trimEnd()
      chars(lead, em)
      if (body !== '') units.push({ kind: 'code', text: body, mark: p.mark, em: new Set(codeStyles(body, p.mark, em)) })
      chars(t.slice(lead.length + body.length), em)
    }
  }
  return units
}

/**
 * A formula in a sentence as its unit, written fresh: the escapes its body
 * came with go, and the ones the heading needs are put in at the end
 * (`escapeInlineFormulas`). Highlight stops at it, as at a link. A body that
 * would end early, or never, is no formula: its characters are text.
 */
function formulaUnits(body: string, em: Set<Emphasis>): Unit[] {
  const text = `{=${withoutEscapes(body)}}`
  if (readInlineFormulaAt(text, 0)?.end !== text.length) return Array.from(text, (ch): Unit => ({ kind: 'char', ch, em: new Set(em) }))
  em.delete('highlight')
  return [{ kind: 'raw', text, em, formula: true }]
}

/** Each run of units under style `e` drops the style from its edge spaces, and wholly when it is all spaces. */
function trimEmphasis(units: Unit[], e: Emphasis): void {
  let k = 0
  while (k < units.length) {
    if (!present(units[k]).em.has(e)) {
      k++
      continue
    }
    let end = k
    while (end < units.length && present(units[end]).em.has(e)) end++
    trimRun(units, k, end, e)
    k = end
  }
}

/** The units from `k` to `end`, one run under `e`: `e` goes from a space at either edge. */
function trimRun(units: Unit[], k: number, end: number, e: Emphasis): void {
  let first = k
  while (first < end && blank(present(units[first]))) first++
  let last = end - 1
  while (last >= first && blank(present(units[last]))) last--
  for (let x = k; x < end; x++) if (x < first || x > last) present(units[x]).em.delete(e)
}

/**
 * A heading's text from its pieces: emphasis in Org's markers, nested,
 * code as `~code~` (or `=code=`), links as given, and a zero-width space
 * wherever Org's rule would read the text otherwise. Checked with the
 * reader and escaped until it reads back as the pieces.
 */
export function writeInline(pieces: readonly InlinePiece[]): string {
  const units = unitsOf(pieces)
  let out = ''
  // The last character written, kept aside: asking the growing string for it copies the string each time.
  let tail: string | undefined
  const put = (written: string) => {
    out += written
    tail = written.charAt(written.length - 1)
  }
  const intended: Span[] = []
  const raws: Atom[] = []
  const formulas: Atom[] = []
  const stack: Array<{ e: Emphasis; start: number }> = []
  // What was written last: a marker that opens, one that closes (or a code
  // span's end, which needs what follows to close it), or anything else.
  let last: 'open' | 'close' | 'other' = 'other'

  // Read through a function: the closures below change `last`.
  const justOpened = () => last === 'open'
  /** Before `first`, the next character out: a closing marker wants room. */
  const room = (first: string | undefined) => {
    if (last === 'close' && !isPost(first)) put(ZWSP)
  }
  const open = (e: Emphasis) => {
    room(MARK[e][0])
    if (!justOpened() && !isPre(tail)) put(ZWSP)
    stack.push({ e, start: out.length })
    put(MARK[e])
    last = 'open'
  }
  const close = () => {
    const top = present(stack.pop())
    put(MARK[top.e])
    intended.push({ start: top.start, end: out.length, mark: MARK[top.e] })
    last = 'close'
  }

  for (const u of units) {
    const below = stack.findIndex((x) => !u.em.has(x.e))
    if (below >= 0) while (stack.length > below) close()
    const opening = EMPHASES.filter((e) => u.em.has(e) && !stack.some((x) => x.e === e))
    // A style opened again after a close can't start on a space: it goes
    // before the markers, with the styles still open.
    if (opening.length > 0 && blank(u)) {
      room((u as { ch: string }).ch)
      put((u as { ch: string }).ch)
      last = 'other'
      u.em = new Set(stack.map((x) => x.e))
      continue
    }
    for (const e of opening) open(e)
    if (u.kind === 'char') {
      room(u.ch)
      put(u.ch)
      last = 'other'
    } else if (u.kind === 'raw') {
      room(u.text[0])
      const atom = { start: out.length, end: out.length + u.text.length, index: raws.length }
      raws.push(atom)
      if (u.formula) formulas.push(atom)
      put(u.text)
      last = 'other'
    } else {
      const mark = codeMarkFor(u.text, u.mark)
      room(mark)
      // An opening marker just written is the contents' start, which counts.
      if (!justOpened() && !isPre(tail)) put(ZWSP)
      const start = out.length
      put(mark + escapeCodeBody(u.text, mark) + mark)
      intended.push({ start, end: out.length, mark })
      last = 'close'
    }
  }
  while (stack.length > 0) close()

  const read = escapeSpans(out, intended, raws)
  out = read.out
  if (!out.includes('{=')) return out
  // A `{=…}` the pieces hold as text would read back as a formula: a
  // zero-width space between its `{` and `=` keeps it text (FX5 2.4).
  const meant = new Set(formulas.map((f) => read.moved(f.start)))
  return escapeInlineFormulas(
    spacedOut(
      out,
      strayFormulas(out, meant).map((at) => at + 1),
    ),
  )
}

/** `text` with a zero-width space before each of `places`, which come in order. */
function spacedOut(text: string, places: readonly number[]): string {
  let out = ''
  let at = 0
  for (const place of places) {
    out += text.slice(at, place) + ZWSP
    at = place
  }
  return out + text.slice(at)
}

/**
 * `out` read back, with a zero-width space wherever a span opens that the
 * writer didn't mean: just inside its first marker (between a highlight's
 * two), or for one that ends early, before its early closing marker. `moved`
 * gives where a place of `out` stands once the spaces are in.
 */
function escapeSpans(out: string, intended: readonly Span[], raws: readonly Atom[]): { out: string; moved: (at: number) => number } {
  const meant = new Map(intended.map((m) => [m.start, m]))
  const spaced = new Set<number>()
  const stop = (sp: Span): number | null => {
    const m = meant.get(sp.start)
    if (m?.mark !== sp.mark) return sp.start + 1
    // A space just after a meant span moves its end past the marker, so the span as read is no longer it.
    if (sp.end === m.end && !spaced.has(m.end)) return null
    return sp.end < m.end || sp.end === m.end ? sp.end - sp.mark.length : sp.start + 1
  }
  scan(out, raws, {}, { spaced, stop })
  const places = [...spaced].sort((a, b) => a - b)
  return { out: spacedOut(out, places), moved: (at) => at + firstFrom(places, at + 1) }
}

/**
 * The marker code is written with: its own, but verbatim (`=…=`, from Emacs)
 * whose text starts with `=` is written as code (`~…~`). Its marker and that
 * `=` would open a highlight, which any later `==` could close, and no
 * escape fits just inside a marker.
 */
export function codeMarkFor(text: string, mark: OrgCodeMark): OrgCodeMark {
  return mark === '=' && text.startsWith('=') ? '~' : mark
}

/**
 * `text` as the editor reads what is typed or pasted: its backtick pairs as
 * code, and each whole `{=…}` outside code a formula in a sentence, as the
 * editor's repair wraps one (`repairInlineFormulas`). A formula's body is
 * read at `options`, the marks it was typed at, and kept in the stored form
 * (FX5 2.1, 2.10). Every row of a paste of several lines reads this way
 * (backlog #1570).
 */
export function textToContent(text: string, options: FormulaOptions): string {
  return writeInline(backtickPieces(text).flatMap((p) => (p.kind === 'text' ? typedFormulaPieces(p.text, options) : [p])))
}

/** Plain text as its text and the formulas in a sentence it holds whole, each body in the stored form. */
function typedFormulaPieces(text: string, options: FormulaOptions): InlinePiece[] {
  const spans = inlineFormulaSpans(text)
  if (spans.length === 0) return [{ kind: 'text', text }]
  const out: InlinePiece[] = []
  let at = 0
  for (const [start, end] of spans) {
    if (start > at) out.push({ kind: 'text', text: text.slice(at, start) })
    out.push({ kind: 'formula', body: storedInlineBody(text.slice(start + 2, end - 1), options) })
    at = end
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at) })
  return out
}

/** Org's emphasis marker for a style, and the style a marker makes. */
export function emphasisMark(e: Emphasis): string {
  return MARK[e]
}
export function emphasisOfMark(c: string): Emphasis | undefined {
  return BY_MARK[c]
}

/**
 * Typed text that has just closed an emphasis at `caret`: Org's rule reads a
 * span whose closing marker ends just before the caret (`*`, or highlight's
 * second `=`). The span's start and end in `text`, markers included, or null.
 */
export function emphasisClosedAt(text: string, caret: number): { start: number; end: number; em: Emphasis } | null {
  const closing = text[caret - 1]
  const em = closing === undefined ? undefined : closing === '=' && text[caret - 2] === '=' ? 'highlight' : BY_MARK[closing]
  if (em === undefined || caret < 2 * MARK[em].length + 1) return null
  for (const sp of scan(text, []).spans) {
    if (sp.end === caret && sp.mark === MARK[em]) return { start: sp.start, end: sp.end, em }
  }
  return null
}
