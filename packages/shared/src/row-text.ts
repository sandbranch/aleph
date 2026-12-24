// A row's text, read: its links, and the text and inline code around them,
// each with its emphasis (E1, docs/plans/inline-emphasis.md). One reader for
// every surface: the renderer draws and edits a row from it, and the desktop
// reads each row with it for the phone's snapshot (M2,
// docs/plans/m2-snapshot-and-captures.md), so the phone never reads Org.
//
// Org links use the form `[[id:UUID][LABEL]]`. LABEL may itself contain
// nested links — this happens when a block whose own content already
// includes a link gets referenced via `[[id:UUID][copied-content]]`. The
// reader counts bracket depth to find where each link ends: a non-greedy
// regex breaks on the nested `]]`.

import { codeTitle } from './code-block.js'
import { dateBlockLabel } from './date-value.js'
import { plainInlineFormula, storedInlineBody } from './formula/inline.js'
import { splitFormula } from './formula/parse.js'
import { withoutEscapes } from './formula/stored.js'
import { inlineFormulaSpans, linkEndAt } from './link-spans.js'
import { ZWSP_RE, type Emphasis, type InlinePiece, type OrgCodeMark } from './org-code.js'
import { readStyled, writeInline, type InlineSegment } from './org-inline.js'
import { closingOfLabel, unescapeOrgLabel } from './org-label.js'
import { readWebLinkAt } from './org-web-link.js'
import { CODE_KIND, FORMULA_KIND } from './types/block.js'
import type { FormulaOptions } from './types/formula.js'
import { UNTITLED_SEARCH_LABEL } from './types/search.js'
import { present } from './present'

interface LinkToken {
  type: 'link'
  id: string
  label: string
  /** The link as written, for a writer that puts it back. */
  raw: string
  em: Emphasis[]
}

/** `[[file:assets/…][label]]` — an attachment (docs/plans/attachments.md). */
interface FileToken {
  type: 'file'
  path: string
  label: string
  raw: string
  em: Emphasis[]
}

/** `[[https://…][label]]`, a web link with a label, or `[[https://…]]`, whose label is its address. */
interface WebToken {
  type: 'web'
  href: string
  label: string
  raw: string
  em: Emphasis[]
}

interface TextToken {
  type: 'text'
  value: string
  em: Emphasis[]
}

/** Inline code (C2, docs/plans/code-and-type.md): `~code~` in the file. */
interface CodeToken {
  type: 'code'
  value: string
  mark: OrgCodeMark
  em: Emphasis[]
}

/** `{=body}`, a formula in a sentence (FX5, docs/plans/fx5-formulas-in-a-sentence.md). */
interface FormulaToken {
  type: 'formula'
  /** The body in its stored form, without the escapes Org needs. */
  body: string
  raw: string
  em: Emphasis[]
}

type Token = LinkToken | FileToken | WebToken | TextToken | CodeToken | FormulaToken
type LinkLike = Omit<LinkToken, 'em'> | Omit<FileToken, 'em'> | Omit<WebToken, 'em'> | Omit<FormulaToken, 'em'>

/**
 * How a text is read. `formulas`, on unless said: a `{=…}` is a formula in a
 * sentence. A formula row, a code block, a tag's name and a search node's
 * query pass `false`, their braces being their own (FX5 2.7).
 */
export interface RowTextOptions {
  formulas?: boolean
}

// Walk content and split into a flat list of top-level tokens. A link's
// label is recursively flattened to plain text — nested inner links lose
// their styling, since the outer link already represents the reference.
// The text around the links is read for inline code and emphasis, the links
// kept whole, as Org reads it (`readStyled`): an emphasis can hold a link
// (E1, docs/plans/inline-emphasis.md). A formula in a sentence is kept whole
// as a link is, and the one that starts first wins (FX5 2.3): a `{=` in a
// link's label is label text, and a formula's links are its own.
function tokenize(content: string, { formulas = true }: RowTextOptions = {}): Token[] {
  const segments: InlineSegment[] = []
  const links: LinkLike[] = []
  const formulaEnds = formulas && content.includes('{=') ? new Map(inlineFormulaSpans(content)) : null
  let i = 0
  let textStart = 0
  const pushText = (from: number, to: number) => {
    segments.push({ kind: 'text', text: content.slice(from, to) })
  }

  while (i < content.length) {
    const atom = atomAt(content, i, formulaEnds)
    if (atom === null) {
      i++
      continue
    }
    if (textStart < i) pushText(textStart, i)
    links[segments.length] = atom.link
    segments.push({ kind: 'atom', text: atom.link.raw })
    i = atom.end
    textStart = i
  }

  if (textStart < content.length) pushText(textStart, content.length)
  return readStyled(segments).map((p): Token => {
    if (p.kind === 'atom') return { ...present(links[p.index]), em: p.em }
    if (p.kind === 'code') return { type: 'code', value: p.text, mark: p.mark, em: p.em }
    return { type: 'text', value: p.text, em: p.em }
  })
}

/** What starts at `i` and is kept whole: a formula in a sentence, a web link, an id or file link; null when none does. */
function atomAt(content: string, i: number, formulaEnds: ReadonlyMap<number, number> | null): { end: number; link: LinkLike } | null {
  const formulaEnd = formulaEnds?.get(i)
  if (formulaEnd !== undefined) {
    const raw = content.slice(i, formulaEnd)
    return { end: formulaEnd, link: { type: 'formula', body: withoutEscapes(raw.slice(2, -1)), raw } }
  }
  const web = content.startsWith('[[http', i) ? readWebLinkAt(content, i) : null
  if (web !== null) {
    const raw = content.slice(i, web.end)
    return { end: web.end, link: { type: 'web', href: web.href, label: web.label ?? web.href, raw } }
  }
  return idOrFileLinkAt(content, i)
}

/** The id or file link that starts at `i`, with its label; null when none does, or its label never closes. */
function idOrFileLinkAt(content: string, i: number): { end: number; link: LinkLike } | null {
  const isId = content.startsWith('[[id:', i)
  if (!isId && !content.startsWith('[[file:', i)) return null
  const headLen = isId ? 5 : 7
  // Find end of the target — the first single `]` after the scheme.
  // Neither a UUID nor an assets path contains `]`, so this is unambiguous.
  const idEnd = content.indexOf(']', i + headLen)
  if (idEnd < 0 || content[idEnd + 1] !== '[') return null
  // Walk the label, counting nested links, so the closing `]]` taken is
  // the outer link's. Unbalanced, the text from `i` is plain text.
  const labelStart = idEnd + 2
  const j = closingOfLabel(content, labelStart)
  if (j < 0) return null
  const target = content.slice(i + headLen, idEnd)
  const label = unescapeOrgLabel(flattenLabel(content.slice(labelStart, j)))
  const raw = content.slice(i, j + 2)
  return { end: j + 2, link: isId ? { type: 'link', id: target, label, raw } : { type: 'file', path: target, label, raw } }
}

function flattenLabel(content: string): string {
  // Content with a line break is a code block's (C3): it goes by its first
  // line with text, as written, since code holds no links.
  if (content.includes('\n')) return codeTitle(content)
  return tokenize(content).map(plainToken).join('')
}

/** A token as plain text: a link by its label, a formula in a sentence as its text (`inlineFormulaText`). */
function plainToken(t: Token): string {
  if (t.type === 'text' || t.type === 'code') return t.value
  return t.type === 'formula' ? inlineFormulaText(t.body) : t.label
}

/**
 * A formula piece as text (FX5 2.8): `{=`, its body with each link by its
 * label, `}`. What a label, a crumb and the search words hold, and what a
 * surface with no value to show draws.
 */
export function inlineFormulaText(body: string): string {
  return plainInlineFormula(body, flattenLabel)
}

/**
 * What a row's content holds, in order: text, inline code, and links, each
 * with its emphasis (E1), empty for none.
 */
export type LinkPiece =
  | { kind: 'text'; text: string; em: Emphasis[] }
  | { kind: 'code'; text: string; mark: OrgCodeMark; em: Emphasis[] }
  | { kind: 'link'; id: string; label: string; em: Emphasis[] }
  | { kind: 'file'; path: string; label: string; em: Emphasis[] }
  | { kind: 'web'; href: string; label: string; em: Emphasis[] }
  /** A formula in a sentence, `{=body}` (FX5): the body in its stored form, without Org's escapes. */
  | { kind: 'formula'; body: string; em: Emphasis[] }

/**
 * `content` as pieces, read the one way every renderer reads a row's links:
 * the editor's first paint and its writes, the static renderers, plain
 * text, and the phone's snapshot. A label holding a link reads flattened, so
 * the outer link is the one pill.
 */
export function linkPieces(content: string, options?: RowTextOptions): LinkPiece[] {
  return tokenize(content, options).map((t): LinkPiece => {
    if (t.type === 'text') return { kind: 'text', text: t.value, em: t.em }
    if (t.type === 'code') return { kind: 'code', text: t.value, mark: t.mark, em: t.em }
    if (t.type === 'file') return { kind: 'file', path: t.path, label: t.label, em: t.em }
    if (t.type === 'web') return { kind: 'web', href: t.href, label: t.label, em: t.em }
    if (t.type === 'formula') return { kind: 'formula', body: t.body, em: t.em }
    return { kind: 'link', id: t.id, label: t.label, em: t.em }
  })
}

/** A piece of a text read as typed: text, or one link whole. */
export type TypedPiece = Extract<LinkPiece, { kind: 'text' | 'link' | 'file' | 'web' }>

/**
 * `text` as typed, each link one whole piece: no emphasis, no inline code and
 * no bare address read in it, so `=2 *3* 4` keeps its stars. How a formula's
 * text is drawn (FX5 2.20): a chip's body in the window, and a formula's title
 * on the phone (backlog #1569). A `[[` that opens no link stays text.
 */
export function typedPieces(text: string): TypedPiece[] {
  const out: TypedPiece[] = []
  let at = 0
  for (let i = text.indexOf('[['); i >= 0; ) {
    const end = linkEndAt(text, i)
    const [link, ...more] = end === null ? [] : linkPieces(text.slice(i, end), { formulas: false })
    if (end === null || link === undefined || link.kind === 'text' || link.kind === 'code' || link.kind === 'formula' || more.length > 0) {
      i = text.indexOf('[[', i + 1)
      continue
    }
    if (i > at) out.push({ kind: 'text', text: text.slice(at, i), em: [] })
    out.push(link)
    at = end
    i = text.indexOf('[[', end)
  }
  if (at < text.length) out.push({ kind: 'text', text: text.slice(at), em: [] })
  return out
}

/** The pieces a writer needs: text, code, each link as written and each formula in a sentence, with their emphasis. */
export function contentPieces(content: string, options?: RowTextOptions): InlinePiece[] {
  return tokenize(content, options).map((t): InlinePiece => {
    if (t.type === 'text') return { kind: 'text', text: t.value, em: t.em }
    if (t.type === 'code') return { kind: 'code', text: t.value, mark: t.mark, em: t.em }
    if (t.type === 'formula') return { kind: 'formula', body: t.body, em: t.em }
    return { kind: 'raw', text: t.raw, em: t.em }
  })
}

/**
 * A row's text as Aleph stores it, whoever wrote it (FX5 2.10): read as
 * pieces, each formula in a sentence with its body in the stored form
 * (`storedInlineBody`), and written by the one writer, `writeInline`, so the
 * main process stores exactly what the window's serialiser writes. The rest
 * of such a row is written as its next edit would write it (a pair of
 * backticks as `~code~`). A text that holds no formula comes back as it is,
 * the same string. Applied to its own result it changes nothing.
 */
export function storedInlineText(content: string, options: FormulaOptions): string {
  if (inlineFormulaSpans(content).length === 0) return content
  return writeInline(contentPieces(content).map((p) => (p.kind === 'formula' ? { ...p, body: storedInlineBody(p.body, options) } : p)))
}

/** Replace [[id:uuid][label]] with just the label (plain text, for breadcrumbs etc.). */
export function contentToPlainText(content: string): string {
  return flattenLabel(content)
}

/**
 * A row's text as a surface naming it shows it (backlog #1641): its plain
 * text (`contentToPlainText`), each formula in its sentence drawn by
 * `valueOf(body)`, and as its text where that gives null. With no formula it
 * is the plain text.
 */
export function shownPlainText(content: string, valueOf: (body: string) => string | null): string {
  if (content.includes('\n') || !content.includes('{=')) return flattenLabel(content)
  return tokenize(content)
    .map((t) => (t.type === 'formula' ? (valueOf(t.body) ?? inlineFormulaText(t.body)) : plainToken(t)))
    .join('')
}

/**
 * The label a node goes by, the one rule for every place that names one
 * (FX2, docs/plans/fx2-formula-rows.md 2.1): a code block by its first line
 * with text (`codeTitle`); a formula by its name, `Rent` for `Rent =800`, or
 * by its text after the `=` when it has none, `SUM(12;12)` for `=SUM(12;12)`
 * (backlog #1509: a link labelled `=SUM(12;12)` read `==SUM(12;12)` in a
 * formula); anything else by its text. `plain` turns a text into the
 * caller's plain form, each caller keeping its own. A formula's text is
 * read as it is drawn, as typed (`typedText`), whatever the caller's form,
 * so a name `+C+` is the label `+C+`, where Org's reading took its markers
 * for markup and gave `C` (backlog #1849).
 */
export function labelOf(content: string, kind: string | null | undefined, plain: (text: string) => string): string {
  if (kind === CODE_KIND) return codeTitle(content)
  if (kind === FORMULA_KIND) {
    const split = splitFormula(content)
    if (split?.name !== undefined && split.name !== null) return typedText(split.name)
    // The stored form's escape after the `=` is no part of the label.
    const body = split === null ? '' : content.slice(split.bodyFrom).replace(ZWSP_RE, '').trimStart()
    if (body !== '') return typedText(body)
  }
  return plain(content)
}

/** `text` read as typed (`typedPieces`): each link by its label, every other character as written. */
function typedText(text: string): string {
  return typedPieces(text)
    .map((p) => (p.kind === 'text' ? p.text : p.label))
    .join('')
}

/**
 * A block's title as plain text, for surfaces that name a block (crumbs,
 * link labels). A search node with no title of its own is named by its kind
 * (`untitledLabel`); every other block reads as its label (`labelOf`).
 */
export function blockTitleText(block: { content: string; kind?: string | null }): string {
  return labelOf(block.content, block.kind, (content) => {
    // A Date value's own block (DT1) reads as the cell shows it.
    const date = dateBlockLabel(content)
    if (date !== null) return date
    const text = flattenLabel(content)
    const untitled = untitledLabel(block.kind)
    return untitled !== undefined && text.trim() === '' ? untitled : text
  })
}

/** What an empty title reads as for a kind that names itself: a search node's. */
export function untitledLabel(kind: string | null | undefined): string | undefined {
  if (kind === 'search') return UNTITLED_SEARCH_LABEL
  return undefined
}
