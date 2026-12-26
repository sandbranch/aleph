// A formula row's text as Aleph stores it, and as it is shown and edited
// (FX2, docs/plans/fx2-formula-rows.md 2.1). The stored form is one, whatever
// the workspace's marks: names in capitals, `;` between arguments, a point
// in numbers, and Org's escape, so the file, the index and every device hold
// the same text and Emacs reads it as text. The shown form has the
// workspace's marks and no escape. Saving turns the one into the other, in
// the window and in the main process alike.
//
// The escape: Org reads markup by its rule (`org-code.ts`) with a link read
// as plain characters, so `=IF([[id:a][Status]]="done";1;0)` is verbatim from
// its first `=` to the one after the link, which can't then be followed. A
// zero-width space right after a marker where a span would open stops it
// opening, as it does in Emacs. The lexer reads one as a space, and as
// nothing inside a string, and a name drops it: an escape changes no value.

import { linkSpans } from '../link-spans.js'
import { isPost, isPre, isSpace, ZWSP } from '../org-code.js'
import type { FormulaOptions } from '../types/formula.js'
import { canonicalFormula, displayFormula } from './canonical.js'

/** Org's markers, code's and emphasis's, each of which opens a span by the one rule. */
const MARKERS = new Set(['=', '~', '*', '/', '+', '_'])

/** The last place each of Org's markers closes a span at, by what stands around it. */
function lastCloses(text: string): Map<string, number> {
  const closes = new Map<string, number>()
  for (let j = 1; j < text.length; j++) {
    const c = text.charAt(j)
    if (MARKERS.has(c) && !isSpace(text[j - 1]) && isPost(text[j + 1])) closes.set(c, j)
  }
  return closes
}

/**
 * `text` with a zero-width space after each marker where Org would open a
 * span, left to right, until it opens none.
 *
 * One walk is enough (#2029). A space can let the marker after it open, which
 * the walk then reaches, and never one before it: a marker takes a space only
 * with a closer further on, which an earlier marker of its kind saw too. What
 * stands ahead of the walk is the text as given, so where each marker last
 * closes is read once.
 */
export function escapeFormulaMarkup(text: string): string {
  const closes = lastCloses(text)
  // A span that would open inside a link's label stays inside it: Org reads
  // the link first. One opening before a link can swallow it. A space never
  // goes into a link or makes one, so the links are read once.
  const links = linkSpans(text)
  let link = 0
  let out = ''
  let copied = 0
  let spaced = false
  for (let i = 0; i < text.length; i++) {
    while ((links[link]?.[1] ?? Infinity) <= i) link++
    spaced = (links[link]?.[0] ?? Infinity) > i && opensAt(text, i, spaced, closes)
    if (!spaced) continue
    out += text.slice(copied, i + 1) + ZWSP
    copied = i + 1
  }
  return out + text.slice(copied)
}

/** Whether Org's rule opens a span at `text[i]`; `spaced` when a space has just gone in before it. */
function opensAt(text: string, i: number, spaced: boolean, closes: ReadonlyMap<string, number>): boolean {
  const c = text.charAt(i)
  if (!MARKERS.has(c) || !(spaced || isPre(text[i - 1])) || i + 1 >= text.length || isSpace(text[i + 1])) return false
  return (closes.get(c) ?? -1) >= i + 2
}

/** `text` without the zero-width spaces outside its links; a link's label keeps the ones its escape needs. */
export function withoutEscapes(text: string): string {
  if (!text.includes(ZWSP)) return text
  let out = ''
  let at = 0
  for (const [start, end] of linkSpans(text)) {
    out += text.slice(at, start).replaceAll(ZWSP, '') + text.slice(start, end)
    at = end
  }
  return out + text.slice(at).replaceAll(ZWSP, '')
}

/** The text Aleph stores for a formula typed at the workspace's marks. */
export function formulaStoredText(typed: string, options: FormulaOptions): string {
  return escapeFormulaMarkup(canonicalFormula(withoutEscapes(typed), options))
}

/** The text shown and edited for a stored formula: the workspace's marks, no escapes. */
export function formulaShownText(stored: string, options: FormulaOptions): string {
  return withoutEscapes(displayFormula(stored, options))
}
