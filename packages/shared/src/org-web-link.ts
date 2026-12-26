// A web link in a heading's text, in Org's own form, which Emacs opens:
// `[[https://…][label]]`, or `[[https://…]]`, which reads as its address.
//
// The address is escaped as Org escapes a link's target (`org-link-escape`):
// a backslash before each bracket, and any backslashes just before a bracket
// or at the end doubled. The label is escaped as every label is
// (`escapeOrgLabel`), and ends at its first `]]`, as Org reads it.

import { escapeOrgLabel, unescapeOrgLabel } from './org-label.js'
import { present } from './present'
import { LinkScan } from './text-scan.js'

/** The schemes a web link starts with: the ones a click can open. */
const SCHEMES = ['https://', 'http://']

export interface WebLinkMatch {
  /** The address, unescaped. */
  href: string
  /** The label, unescaped, or null for a link written as its address alone. */
  label: string | null
  /** Where the link ends in the text, past its closing `]]`. */
  end: number
}

/** `href` as it goes between `[[` and `]`. */
export function escapeLinkTarget(href: string): string {
  // Each run of backslashes is tried from its start alone, as `unescapeLinkTarget` tries it.
  return href.replace(/(?<!\\)(\\*)([[\]]|$)/gu, (_, bs: string, br: string) => bs + bs + (br === '' ? '' : '\\') + br)
}

/** The address `escapeLinkTarget` was given. */
export function unescapeLinkTarget(target: string): string {
  // The lookbehind tries a run of backslashes from its start alone: from each place in it, a long run costs its square (#2022).
  return target.replace(/(?<!\\)(\\+)(?=[[\]]|$)/gu, (bs: string) => '\\'.repeat(Math.floor(bs.length / 2)))
}

/** Where an address read from `from` stops: the first bracket no backslash escapes, or the text's end; -1 at a line break. */
function addressStop(s: string, from: number): number {
  let j = from
  let slashes = 0
  for (; j < s.length; j++) {
    const c = present(s[j])
    if (c === '\n') return -1
    if (c === '\\') {
      slashes++
      continue
    }
    if ((c === ']' || c === '[') && slashes % 2 === 0) break
    slashes = 0
  }
  return j
}

/** Where a web link lies: its address up to `addressEnd`, and `end` past its closing `]]`. */
export interface WebLinkBounds {
  addressEnd: number
  end: number
}

/** The bounds of the web link starting at `i` in `s`, its address and label unread; null when there is none there. */
export function webLinkBounds(s: string, i: number, scan: LinkScan = new LinkScan(s)): WebLinkBounds | null {
  if (s[i] !== '[' || s[i + 1] !== '[') return null
  const start = i + 2
  const scheme = SCHEMES.find((sc) => s.startsWith(sc, start))
  if (scheme === undefined) return null
  const j = addressStop(s, start + scheme.length)
  if (s[j] !== ']' || j === start + scheme.length) return null
  if (s[j + 1] === ']') return { addressEnd: j, end: j + 2 }
  if (s[j + 1] !== '[') return null
  const close = scan.labelEnd(j + 2)
  if (close < 0) return null
  const newline = scan.newline(j + 2)
  return newline >= 0 && newline < close ? null : { addressEnd: j, end: close + 2 }
}

/** The web link starting at `i` in `s`, or null when there is none there. */
export function readWebLinkAt(s: string, i: number, scan?: LinkScan): WebLinkMatch | null {
  const bounds = webLinkBounds(s, i, scan)
  if (bounds === null) return null
  const { addressEnd, end } = bounds
  const href = unescapeLinkTarget(s.slice(i + 2, addressEnd))
  return { href, label: end === addressEnd + 2 ? null : unescapeOrgLabel(s.slice(addressEnd + 2, end - 2)), end }
}

/**
 * A web link as written: `[[href][label]]`, or `[[href]]` when the label is
 * the address itself or empty, as Org writes a link with no description.
 */
export function formatOrgWebLink(href: string, label: string): string {
  const target = escapeLinkTarget(href)
  return label === '' || label === href ? `[[${target}]]` : `[[${target}][${escapeOrgLabel(label)}]]`
}
