// ---------------------------------------------------------------------------
// Inline link rendering helpers (shared by OutlineItem and HoistTitle)
//
// A row's text is read in @aleph/shared (`linkPieces`, `row-text.ts`), where
// the main process reads it too, for the phone's snapshot. What is here
// draws it, and what only a window needs: URLs, chips, the editor's marks.
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
}

import { closingOfLabel,
  contentPieces,
  emphasisKey,
  figureKindOf,
  formatOrgFileLink,
  hasFigure,
  linkPieces,
  previewSiteOf,
  webLinkBounds,
  LinkScan,
  writeInline,
  type Emphasis,
  type InlinePiece,
  type LinkPiece,
  type OrgCodeMark,
  type RowTextOptions, present } from '@aleph/shared'
import { isLinkifiableTld } from './tlds.js'
import { AUTO_LINK_HINT } from './platform.js'
import { fileNodeOf } from './file-nodes.js'
import { isClipping } from './clipping-ids.js'
import { pdfChipThumb } from './chip-thumbs.js'
import { formulaChipHtml, formulaChipText, type BodyPiece } from './inline-formula-dom.js'
import { fieldChipHtml, formulaTextParts } from './formula-field-dom.js'

/** A URL link's tooltip, which says how it opens (lib/platform.ts). */
export { AUTO_LINK_HINT }

// URL detection runs in three branches (tried in regex-alternative order
// — leftmost wins, lastIndex advances past the consumed text):
//   1. Scheme URLs:   `https?://...`
//   2. www-prefixed:  `www.foo.bar/...`  — bare prefix is the signal.
//   3. Bare domains:  `foo.com/...`      — TLD captured generically and
//                                          validated against `tlds.ts`
//                                          so filenames don't false-positive.
//
// `(?<!@)` excludes the right-hand side of an email (`user@foo.com`).
// Trailing sentence punctuation `.,;:!?)]}'"\`` is stripped from the match
// — `see foo.com.` opens `https://foo.com`.
const URL_TAIL = '(?::\\d+)?(?:[/?#][^\\s<>"\'`\\[\\]{}|\\\\^]*)?'
const URL_RE = new RegExp(
  // 1. https?://...
  `\\bhttps?:\\/\\/[^\\s<>"'\`\\[\\]{}|\\\\^]+` +
    '|' +
    // 2. www.<host>...
    `\\bwww\\.[\\w-]+(?:\\.[\\w-]+)+${URL_TAIL}` +
    '|' +
    // 3. <host>.<tld>... — TLD captured as group 1, then validated in JS.
    `(?<!@)\\b(?:[\\w-]+\\.)+([a-z]{2,24})\\b${URL_TAIL}`,
  'gi',
)
const TRAILING_PUNCT_RE = /[.,;:!?)\]}'"`]+$/

/** Trim trailing sentence punctuation that the URL regex greedily captured. */
function trimUrlTail(match: string): string {
  return match.replace(TRAILING_PUNCT_RE, '')
}

/** True if the match is a real URL we should linkify. The regex's
 * bare-domain branch is intentionally permissive (any 2-24 char alpha
 * TLD) — this filter rejects non-TLD captures so `app.py`/`README.md`
 * stay plain text. */
function isValidUrlMatch(match: RegExpExecArray): boolean {
  // Branches 1 & 2 don't populate group 1 — they're always valid URLs.
  const tldFromBareBranch = match[1]
  if (tldFromBareBranch === undefined) return true
  return isLinkifiableTld(tldFromBareBranch)
}

/** Normalize an auto-detected URL into something `open_url` (http(s)-only)
 * can accept. Prepends `https://` when the match lacked a scheme. */
export function normalizeAutoLinkUrl(raw: string): string {
  const trimmed = raw.trim()
  if (/^https?:\/\//i.test(trimmed)) return trimmed
  return `https://${trimmed}`
}

/**
 * The address `text` is when it is one web address and nothing else, as a
 * click opens it (`https://` added when it has no scheme), or null. A paste
 * of one over selected text links the text to it.
 */
export function asWebAddress(text: string): string | null {
  const trimmed = text.trim()
  if (trimmed === '' || /\s/u.test(trimmed)) return null
  const segments = splitUrlSegments(trimmed)
  if (segments.length !== 1 || present(segments[0]).kind !== 'url' || present(segments[0]).value !== trimmed) return null
  return normalizeAutoLinkUrl(trimmed)
}

/** Return [{ kind: 'text', value } | { kind: 'url', value }] segments of a
 * plain-text string. URLs are not HTML-escaped; callers must escape them. */
export function splitUrlSegments(text: string): Array<{ kind: 'text' | 'url'; value: string }> {
  const out: Array<{ kind: 'text' | 'url'; value: string }> = []
  URL_RE.lastIndex = 0
  let last = 0
  let m: RegExpExecArray | null
  while ((m = URL_RE.exec(text)) !== null) {
    if (!isValidUrlMatch(m)) {
      // Bare-domain branch matched a non-TLD (e.g., `app.py`). Skip the
      // match but only advance by 1 — a real URL might start mid-token.
      if (URL_RE.lastIndex === m.index) URL_RE.lastIndex = m.index + 1
      continue
    }
    const url = trimUrlTail(m[0])
    if (url.length === 0) continue
    const matchEnd = m.index + url.length
    if (m.index > last) out.push({ kind: 'text', value: text.slice(last, m.index) })
    out.push({ kind: 'url', value: url })
    last = matchEnd
    URL_RE.lastIndex = matchEnd
  }
  if (last < text.length) out.push({ kind: 'text', value: text.slice(last) })
  return out
}

/** Render a plain-text string as HTML, each address in it a web link's
 * pill (`autoLinkHtml`). Non-URL text is HTML-escaped. */
export function linkifyTextToHtml(text: string): string {
  return splitUrlSegments(text)
    .map((seg) => (seg.kind === 'url' ? autoLinkHtml(seg.value) : escapeHtml(seg.value)))
    .join('')
}

/** Whether `text` holds a web link in its Org form: a paste of one lands live. */
export function hasWebLink(text: string): boolean {
  const scan = new LinkScan(text)
  for (let i = text.indexOf('[[http'); i >= 0; i = text.indexOf('[[http', i + 1)) {
    if (webLinkBounds(text, i, scan) !== null) return true
  }
  return false
}

export function hasLinks(content: string): boolean {
  return content.includes('[[id:') || content.includes('[[file:')
}

// A row's text, read, lives in @aleph/shared, where the phone's snapshot
// reads it in the main process too.
export { blockTitleText, contentToPlainText, linkPieces, untitledLabel } from '@aleph/shared'

/**
 * Two rows' text as one, for a merge or a paste. Plain concatenation can
 * undo a code span at the seam: `~a~` followed by `b` is text in Org, so the
 * pieces are written again together (`writeInline`).
 */
export function joinContent(...contents: string[]): string {
  return writeInline(contents.flatMap((content) => contentPieces(content)))
}

// Typed or pasted text as a row's content lives in @aleph/shared, where a
// paste of rows in the main process reads it too.
export { backtickPieces, textToContent } from '@aleph/shared'

/** The `[[file:…]]` attachments named in `content`, in order. */
export function fileLinksIn(content: string): Array<{ path: string; label: string }> {
  return linkPieces(content).flatMap((p) => (p.kind === 'file' ? [{ path: p.path, label: p.label }] : []))
}

/** What shows under a row, in the order its text names it: a file's figure, a web link's card. */
export type RowPreviewItem = { kind: 'file'; path: string; label: string } | { kind: 'link'; href: string }

/**
 * The figures and web links of `content`, in its order, each once
 * (docs/plans/web-link-pill.md): a file link that has a figure, a web link
 * with its label, an address written bare.
 */
export function rowPreviewItems(content: string): RowPreviewItem[] {
  const out: RowPreviewItem[] = []
  const seen = new Set<string>()
  const add = (key: string, item: RowPreviewItem) => {
    if (seen.has(key)) return
    seen.add(key)
    out.push(item)
  }
  for (const p of linkPieces(content)) {
    if (p.kind === 'file' && hasFigure(p.path)) add(`file:${p.path}`, { kind: 'file', path: p.path, label: p.label })
    else if (p.kind === 'web') add(`link:${p.href}`, { kind: 'link', href: p.href })
    else if (p.kind === 'text') {
      for (const seg of splitUrlSegments(p.text)) {
        if (seg.kind !== 'url') continue
        const href = normalizeAutoLinkUrl(seg.value)
        add(`link:${href}`, { kind: 'link', href })
      }
    }
  }
  return out
}

/**
 * `content` with its first `[[file:PATH][…]]` link removed — the figure's
 * Delete (A2, docs/plans/attachments.md). The bytes stay; only the link
 * goes. Doubled spaces the removal leaves are folded, ends trimmed.
 */
export function removeFileLink(content: string, path: string): string {
  const head = `[[file:${path}][`
  const start = content.indexOf(head)
  if (start < 0) return content
  const j = closingOfLabel(content, start + head.length)
  if (j < 0) return content
  return (content.slice(0, start) + content.slice(j + 2)).replace(/  +/g, ' ').trim()
}

/** If content is exactly one `[[file:…]]` link and nothing else, its path
 * and label. A sole image's figure opens by default under its chip (A2,
 * docs/plans/attachments.md). */
export function parseSoleFileLink(content: string): { path: string; label: string } | null {
  const pieces = linkPieces(content.trim())
  if (pieces.length !== 1) return null
  const only = present(pieces[0])
  return only.kind === 'file' ? { path: only.path, label: only.label } : null
}

/**
 * The text the editor shows for `content`, character for character: what
 * caret offsets count. Inline code keeps its two hidden backticks
 * (`inlineCodeHtml`), which `contentToPlainText` leaves out, and a formula in
 * a sentence its chip's whole text, whatever value is drawn in its place
 * (`formulaChipText`, FX5 2.20).
 */
export function contentToVisibleText(content: string, options?: RowTextOptions): string {
  return linkPieces(content, options)
    .map((p) => (p.kind === 'text' ? p.text : p.kind === 'code' ? `\`${p.text}\`` : p.kind === 'formula' ? formulaChipText(p.body) : p.label))
    .join('')
}

/** If content is exactly one org link and nothing else, return its id and label. */
export function parseSoleLink(content: string): { id: string; label: string } | null {
  const trimmed = content.trim()
  const pieces = linkPieces(trimmed)
  if (pieces.length !== 1) return null
  const only = present(pieces[0])
  if (only.kind !== 'link') return null
  return { id: only.id, label: only.label }
}

/** Replace [[id:uuid][label]] with styled spans. Plain-text segments
 * additionally have http(s) URLs wrapped as `<span class="auto-link">`. */
export function renderLinksHTML(content: string): string {
  return piecesHtml(linkPieces(content))
}

/** `pieces` as the HTML the editor and the read-only rows draw: text, code, chips, pills and formulas' chips, in runs of one style. */
export function piecesHtml(pieces: readonly LinkPiece[]): string {
  return emphasisRuns(pieces, (p) => {
    if (p.kind === 'text') return linkifyTextToHtml(p.text)
    if (p.kind === 'code') return inlineCodeHtml(p.text, p.mark)
    if (p.kind === 'file') return fileChipHtml(p.path, p.label)
    if (p.kind === 'web') return webLinkHtml(p.href, p.label)
    if (p.kind === 'formula') return formulaChipHtml(p.body, bodyPieceHtml)
    return linkHtml(p.id, p.label)
  })
}

/** A piece of a formula's body (FX5 2.20): its text as typed, no address linked in it; a link as its pill. */
function bodyPieceHtml(p: BodyPiece): string {
  return p.kind === 'text' ? escapeHtml(p.text) : piecesHtml([p])
}

/**
 * A formula's text as its editor's first paint draws it (backlog #1562, D4):
 * as typed, each link a pill, each reference to a property from `from` its
 * chip, and a zero-width space after a last atom, as `ensureTrailingTextNode`
 * puts one.
 */
export function formulaTextHtml(content: string, from: number): string {
  const parts = formulaTextParts(content, from)
  const html = parts.map((p) => (p.kind === 'field' ? fieldChipHtml(p, bodyPieceHtml) : bodyPieceHtml(p))).join('')
  const last = parts[parts.length - 1]
  return last === undefined || last.kind === 'text' ? html : `${html}\u200B`
}

/** A web link's tooltip: its address, and how it opens. */
function webLinkHint(href: string): string {
  return `${href}\n${AUTO_LINK_HINT}`
}

/**
 * What a web link's pill carries (docs/plans/web-link-pill.md): it is one
 * piece the caret steps over, as a link to a node is, its label set in Edit
 * link's panel; its address for a Cmd+click and the toolbar; its site, by
 * which the site-icons stylesheet draws the site's icon before the label
 * (`lib/site-icons.ts`), a globe until then.
 */
function webPillAttrs(href: string): string {
  const site = previewSiteOf(href)
  return `contenteditable="false" data-href="${escapeHtml(href)}"${site === null ? '' : ` data-site="${escapeHtml(site)}"`} title="${escapeHtml(webLinkHint(href))}"`
}

/**
 * A web link with its label (`[[https://…][label]]`), drawn as its pill: the
 * label in a span of its own, which takes the line a link to a node takes,
 * so the icon before it stands clear of it.
 */
export function webLinkHtml(href: string, label: string): string {
  return `<span class="web-link" ${webPillAttrs(href)}><span class="web-link-label">${escapeHtml(label)}</span></span>`
}

/**
 * An address in a row's text, written bare, drawn as a web link's pill: its
 * text is the address as written, which a save writes back.
 */
export function autoLinkHtml(raw: string): string {
  return `<span class="auto-link" ${webPillAttrs(normalizeAutoLinkUrl(raw))}><span class="web-link-label">${escapeHtml(raw)}</span></span>`
}

/**
 * Inline emphasis drawn (E1, docs/plans/inline-emphasis.md): each run of
 * neighbours with the same styles in one `span.em`, its styles as classes
 * (`em-bold`, `em-italic`, `em-underline`, `em-strike`). No markers: they
 * are the file's.
 */
function emphasisHtml(em: readonly Emphasis[], inner: string): string {
  if (em.length === 0) return inner
  return `<span class="em ${em.map((e) => `em-${e}`).join(' ')}" data-em="${em.join(' ')}">${inner}</span>`
}

/** `items` drawn by `draw`, neighbours with the same styles in one run. */
function emphasisRuns<T extends { em: Emphasis[] }>(items: readonly T[], draw: (item: T) => string): string {
  let html = ''
  let k = 0
  for (let first = items[k]; first !== undefined; first = items[k]) {
    const key = emphasisKey(first.em)
    let inner = ''
    for (let item: T | undefined = first; item !== undefined && emphasisKey(item.em) === key; item = items[++k]) inner += draw(item)
    html += emphasisHtml(first.em, inner)
  }
  return html
}

/**
 * One `[[id:…]]` link as drawn: a pill, or, when it names a file node, that
 * file's chip, carrying the link's id so it is written back as the link
 * (docs/plans/clones-pills-links.md).
 */
function linkHtml(id: string, label: string): string {
  const node = fileNodeOf(id)
  if (node !== undefined) return fileChipHtml(node.path, node.label, id)
  const clipping = isClipping(id) ? ' data-clipping=""' : ''
  return `<span class="inline-link" contenteditable="false" data-link-id="${escapeHtml(id)}"${clipping}>${escapeHtml(label)}</span>`
}

/**
 * `content` with each mention of a file node read as that node's file link:
 * what a row's figures are drawn from, so a mention of an image shows the
 * image as every other place of it does. Read only: it is never written.
 */
export function withFileNodes(content: string): string {
  if (!content.includes('[[id:')) return content
  let changed = false
  const pieces = contentPieces(content).map((p): InlinePiece => {
    if (p.kind !== 'raw' || !p.text.startsWith('[[id:')) return p
    const node = fileNodeOf(p.text.slice(5, p.text.indexOf(']')))
    if (node === undefined) return p
    changed = true
    return { kind: 'raw', text: formatOrgFileLink(node.path, node.label), em: p.em ?? [] }
  })
  return changed ? writeInline(pieces) : content
}

/**
 * `content` with its first attachment of the file at `path` taken out: a
 * `[[file:…]]` link, or a mention of a file node holding that file. The
 * figure's Delete, on the text as stored.
 */
export function removeAttachmentLink(content: string, path: string): string {
  if (content.includes(`[[file:${path}][`)) return removeFileLink(content, path)
  const pieces = contentPieces(content)
  const at = pieces.findIndex(
    (p) => p.kind === 'raw' && p.text.startsWith('[[id:') && fileNodeOf(p.text.slice(5, p.text.indexOf(']')))?.path === path,
  )
  if (at < 0) return content
  return writeInline(pieces.filter((_, i) => i !== at)).replace(/  +/g, ' ').trim()
}

/**
 * Inline code drawn in text (C2, docs/plans/code-and-type.md): the code
 * between two backticks, hidden. The backticks are real characters, drawn
 * transparent and narrowed to the code's side padding (`.code-mark`), so a
 * caret stops inside and outside each edge, and a copy holds them.
 * `data-mark` keeps Org's `=verbatim=` for the writer.
 */
function inlineCodeHtml(text: string, mark: OrgCodeMark): string {
  const attr = mark === '=' ? ' data-mark="="' : ''
  return `<code class="inline-code"${attr}><span class="code-mark">\`</span>${escapeHtml(text)}<span class="code-mark">\`</span></code>`
}

/** The URL an attachment's bytes are served at (electron/main/index.ts:
 * the `aleph-asset:` handler, scoped to the open workspace's `assets/`);
 * with `thumb`, a card's picture small (`lib/card-thumbs.ts`). */
export function assetUrl(relPath: string, host: 'workspace' | 'thumb' = 'workspace'): string {
  return `aleph-asset://${host}/${relPath.split('/').map(encodeURIComponent).join('/')}`
}

/**
 * What a chip starts with (TASKS.md, Outliner, your answers of 2026-10-18):
 * an image's own picture; a PDF's first page, its mark until that is drawn
 * (`lib/chip-thumbs.ts`); a video's first frame with a play mark on it; and
 * for audio and every other file, a solid mark of its kind in the
 * thumbnail's place. None holds text, so the chip's text stays its label.
 */
function chipLead(path: string): string {
  const url = escapeHtml(assetUrl(path))
  switch (figureKindOf(path)) {
    case 'image':
      return `<img class="file-chip-thumb" src="${url}" alt="" draggable="false">`
    case 'pdf': {
      const page = pdfChipThumb(path, assetUrl(path))
      const style = page === null ? '' : ` style="background-image: url(&quot;${page}&quot;)"`
      return `<span class="file-chip-thumb file-chip-thumb--pdf" data-thumb-for="${escapeHtml(path)}"${style}></span>`
    }
    case 'video':
      // `#t=` shows that frame where the video would show a black one.
      return `<span class="file-chip-thumb file-chip-thumb--video"><video src="${url}#t=0.1" muted preload="metadata" tabindex="-1"></video></span>`
    case 'audio':
      return '<span class="file-chip-mark file-chip-mark--audio"></span>'
    default:
      return '<span class="file-chip-mark file-chip-mark--file"></span>'
  }
}

/** An attachment drawn in text: a chip with the file's name, and a small
 * thumbnail when it is an image (docs/plans/attachments.md). Atomic in the
 * editor, as a pill is. */
export function fileChipHtml(path: string, label: string, linkId?: string): string {
  const thumb = chipLead(path)
  // A mention of a file node is the node's chip, and keeps the link's id.
  const link = linkId === undefined ? '' : ` data-link-id="${escapeHtml(linkId)}"`
  return `<span class="file-chip" contenteditable="false" data-file-path="${escapeHtml(path)}"${link}>${thumb}<span class="file-chip-label">${escapeHtml(label)}</span></span>`
}

/**
 * The content a wrapper block gets when the user types a character on a pill.
 *
 * Typing beside a clone pill reifies it into a wrapper block whose content is
 * the link plus the typed character, with a space between them so the
 * character visually detaches from the pill. The user deletes that space in
 * the rare case they do not want it.
 *
 * The two reify paths differ in what they rebind — an outline row retargets
 * its placement, a property value rebinds its ref — and they agreed on this
 * shape through a pair of comments pointing at each other ("matching the
 * property-value reify" / "mirrors the outline-row path"). One definition,
 * so the space cannot drift on one side only.
 */
export function reifiedPillContent(
  char: string,
  link: string,
  side: 'left' | 'right',
): string {
  return side === 'left' ? `${char} ${link}` : `${link} ${char}`
}
