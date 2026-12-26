// A block's text as markup, read with the app's one reader of links and emphasis
// (`linkPieces`, the N3 plan's section 4.10).

import { inlineFormulaText, linkPieces, type Emphasis, type LinkPiece } from '@aleph/shared'
import { html, type Html } from './html.js'

/** The schemes a page links to. Any other address is shown as its label. */
const SCHEMES = new Set(['http:', 'https:', 'mailto:'])

/**
 * The address a page may link to for `address`, in the form the browser's parser reads it,
 * which is also the form its scheme is judged in; null when the text is no address or its
 * scheme is another.
 */
export function linkedAddress(address: string): string | null {
  if (!URL.canParse(address)) return null
  const url = new URL(address)
  return SCHEMES.has(url.protocol) ? url.href : null
}

/** A link out of the instance, which tells the site nothing and passes it no standing. */
export function outwardLink(address: string, label: string): Html | string {
  const href = linkedAddress(address)
  return href === null ? label : html`<a rel="noopener noreferrer nofollow ugc" href="${href}">${label}</a>`
}

function bare(piece: LinkPiece, link: (id: string) => string | null): Html | string {
  switch (piece.kind) {
    case 'text':
      return piece.text
    case 'code':
      return html`<code>${piece.text}</code>`
    case 'formula':
      return html`<code>${inlineFormulaText(piece.body)}</code>`
    case 'file':
      return piece.label
    case 'web':
      return outwardLink(piece.href, piece.label)
    case 'link': {
      const path = link(piece.id)
      return path === null ? piece.label : html`<a href="${path}">${piece.label}</a>`
    }
  }
}

const EMPHASIS: Record<Emphasis, (inner: Html | string) => Html> = {
  bold: (inner) => html`<strong>${inner}</strong>`,
  italic: (inner) => html`<em>${inner}</em>`,
  underline: (inner) => html`<u>${inner}</u>`,
  strike: (inner) => html`<s>${inner}</s>`,
  highlight: (inner) => html`<mark>${inner}</mark>`,
}

/** `content` as markup. `link` answers the path of a block's page when the block is published here, else null. */
export function inlineHtml(content: string, link: (id: string) => string | null): Html {
  const pieces = linkPieces(content).map((piece) => piece.em.reduceRight((inner, em) => EMPHASIS[em](inner), bare(piece, link)))
  return html`${pieces}`
}
