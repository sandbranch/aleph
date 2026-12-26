// The spans of a row's text that hold an address or a link, which an
// unlinked mention never lands in: a name inside one is no mention to offer,
// and "Link this" would splice a link into the middle of the address or of
// the outer link's label. One rule for the list that offers the mention
// (`getUnlinkedMentions`) and the splice that makes it (`linkUnlinkedMention`).
//
// A span is a `[[id:…]]` or `[[file:…]]` link, a web link (`[[https://…][label]]`
// or `[[https://…]]`), each whole with its label, or a bare address
// (`https://…`, `http://…`, `www.…`) up to the next space.
//
// A formula in a sentence, `{=…}` (FX5, docs/plans/fx5-formulas-in-a-sentence.md
// 2.2 and 2.3), is found here too, since its end depends on the links inside
// it and a link's on the formulas after it: the scanner the reader, the
// writer and the keeper share. `blankLinkSpans` blanks a formula whole, so
// no name is offered as a mention from inside one.
//
// A reader that fails at one place of a text answers for the places after it
// from what it has read once (`text-scan.ts`, `formulaWalks`), so a long run
// of openers that never close costs its length (#2022). The formula walk can
// read a stretch of a text as if it stood alone, which is how a label is read
// where it lies (`row-levels.ts`, #2023).

import { ZWSP_RE } from './org-code.js'
import { webLinkBounds } from './org-web-link.js'
import { present } from './present'
import { LinkScan } from './text-scan.js'

/** Where a bare address starts: a scheme or `www.`, with no letter or digit before it. */
const BARE = /(?:https?:\/\/|www\.)/iy
/** Punctuation that ends a sentence after an address, left out of it. */
const TRAILING = /[.,;:!?)\]}'"]/u
const WORD_CHAR = /[\p{L}\p{N}]/u

/** `[start, end)` of each span of `content` that holds an address or a link, in order. */
export function linkSpans(content: string): Array<[number, number]> {
  const spans: Array<[number, number]> = []
  const scan = new LinkScan(content)
  let i = 0
  while (i < content.length) {
    if (content.startsWith('[[', i)) {
      const end = linkEndAt(content, i, scan)
      if (end !== null) {
        spans.push([i, end])
        i = end
        continue
      }
    } else {
      const end = bareEnd(content, i)
      if (end !== null) {
        spans.push([i, end])
        i = end
        continue
      }
    }
    i++
  }
  return spans
}

/** The end of the bare address starting at `i` (trailing punctuation left out), or null when none starts there. */
function bareEnd(content: string, i: number): number | null {
  if (content[i] !== 'h' && content[i] !== 'H' && content[i] !== 'w' && content[i] !== 'W') return null
  BARE.lastIndex = i
  if (!BARE.test(content) || (i !== 0 && WORD_CHAR.test(present(content[i - 1])))) return null
  let end = i
  while (end < content.length && !/[\s<>]/u.test(present(content[end]))) end++
  // Back from the end a character at a time: a `+$` pattern is tried at each place of a long run of punctuation (#2022).
  while (end > i && TRAILING.test(present(content[end - 1]))) end--
  return end
}

/** The end of the id, file or web link starting at `i`, or null when none starts there. A caller asking at many places of one text hands in one `LinkScan` of it. */
export function linkEndAt(content: string, i: number, scan: LinkScan = new LinkScan(content)): number | null {
  const web = webLinkBounds(content, i, scan)
  if (web !== null) return web.end
  const head = content.startsWith('[[id:', i) ? 5 : content.startsWith('[[file:', i) ? 7 : 0
  if (head === 0) return null
  const mid = scan.bracket(i + head)
  if (mid < 0) return null
  if (content[mid + 1] === ']') return mid + 2 // a link with no label
  if (content[mid + 1] !== '[') return null
  // The label may hold links of its own: the closing `]]` is the outer one's.
  const close = scan.labelClose(mid + 2)
  return close < 0 ? null : close + 2
}

/** Past the string that opens at `i`, a `"` (a `""` inside it is a quote); -1 when it never closes. */
function stringEnd(content: string, i: number, scan: LinkScan): number {
  let j = i + 1
  for (;;) {
    const quote = scan.next('"', j)
    if (quote < 0) return -1
    if (content[quote + 1] !== '"') return quote + 1
    j = quote + 2
  }
}

/** `stringEnd` for every `"` of one text, read once from its end. */
function stringEnds(content: string): (i: number) => number {
  // At each place, past the first quote from there that is not doubled.
  const past = new Int32Array(content.length + 2).fill(-1)
  const at = (j: number): number => past[j] ?? -1
  for (let j = content.length - 1; j >= 0; j--) {
    if (content[j] !== '"') past[j] = at(j + 1)
    else past[j] = content[j + 1] === '"' ? at(j + 2) : j + 1
  }
  return (i) => at(i + 1)
}

/**
 * Past the link or the string that starts at `j`, read in the text up to
 * `end`: -1 for a string that never closes, null when neither starts there. A
 * link that runs past `end` is none, and a string that does ends the walk.
 */
function pastAtom(content: string, j: number, end: number, scan: LinkScan, pastString: (i: number) => number): number | null {
  const c = content[j]
  if (c === '"') return pastString(j)
  return linkEndWithin(content, j, end, scan)
}

/** The `}` the formula walk from `from` ends at: the first before `end` at brace depth 0 outside a link and outside a string; -1 when none. */
function formulaCloseAt(content: string, from: number, end: number, scan: LinkScan): number {
  const pastString = (i: number) => stringEnd(content, i, scan)
  let depth = 0
  let j = from
  while (j < end) {
    const past = pastAtom(content, j, end, scan, pastString)
    if (past === -1) return -1
    if (past !== null) {
      j = past
      continue
    }
    const c = content[j]
    if (c === '}' && depth === 0) return j
    if (c === '{') depth++
    else if (c === '}') depth--
    j++
  }
  return -1
}

/**
 * The formula in a sentence that starts at `i` (FX5 2.2): `{=`, its body as
 * written, and the first `}` at brace depth 0 outside a link and outside a
 * string. Braces nest. Null when `content` holds no `{=` at `i`, or no such
 * `}` after it: the text is then plain text.
 */
export function readInlineFormulaAt(content: string, i: number): { end: number; body: string } | null {
  if (content[i] !== '{' || content[i + 1] !== '=') return null
  const close = formulaCloseAt(content, i + 2, content.length, new LinkScan(content))
  return close < 0 ? null : { end: close + 1, body: content.slice(i + 2, close) }
}

/** The formula walk from `from`, as `formulaCloseAt` makes it, for one text up to `end`. */
interface Walk {
  content: string
  end: number
  scan: LinkScan
  pastString: (i: number) => number
  /** What the walk from each place gave, so that no place is walked twice. */
  closed: Map<number, number>
}

/** What the walk from `j` gives, when what it rests on is known; else the place to walk from first. */
function stepFrom({ content, end, scan, pastString, closed }: Walk, j: number): { close: number } | { first: number } {
  const known = (k: number): number | undefined => (k < 0 || k >= end ? -1 : closed.get(k))
  const from = (k: number) => {
    const close = known(k)
    return close === undefined ? { first: k } : { close }
  }
  const past = pastAtom(content, j, end, scan, pastString)
  if (past !== null) return from(past)
  const c = content[j]
  if (c === '}') return { close: j }
  if (c !== '{') return from(j + 1)
  // A brace inside: the walk goes on past the one that closes it.
  const inner = known(j + 1)
  if (inner === undefined) return { first: j + 1 }
  return from(inner < 0 ? -1 : inner + 1)
}

/** `formulaCloseAt` from `at`, keeping what each place on the way gives; the places that wait on one ahead are on a list. */
function keptClose(walk: Walk, at: number): number {
  if (at >= walk.end) return -1
  const waiting = [at]
  for (let j = waiting[waiting.length - 1]; j !== undefined; j = waiting[waiting.length - 1]) {
    if (walk.closed.has(j)) {
      waiting.pop()
      continue
    }
    const step = stepFrom(walk, j)
    if ('first' in step) waiting.push(step.first)
    else walk.closed.set(j, step.close)
  }
  return walk.closed.get(at) ?? -1
}

/**
 * The formula walks of one text. Each answers for the text up to `end`, read
 * as if it stood alone, to a reader that asks at many places of it. A walk
 * that closes is stepped over by its reader, so it is read once. After one
 * that doesn't, what each place gives is kept, so asking at each `{=` of a
 * long text walks it once (#2022).
 */
export function formulaWalks(content: string, scan: LinkScan, keeping = false): (end: number) => (from: number) => number {
  let strings: ((i: number) => number) | null = null
  return (end) => {
    let kept: Walk | null = null
    const keep = (): Walk => ({ content, end, scan, pastString: (strings ??= stringEnds(content)), closed: new Map() })
    if (keeping) kept = keep()
    return (from) => {
      if (kept === null) {
        const close = formulaCloseAt(content, from, end, scan)
        if (close >= 0) return close
        kept = keep()
        return -1
      }
      return keptClose(kept, from)
    }
  }
}

/** Where the link that starts at `i` ends, in the text up to `end`: null when none does, or it runs past `end`. */
export function linkEndWithin(content: string, i: number, end: number, scan: LinkScan): number | null {
  const past = content[i] === '[' && content[i + 1] === '[' ? linkEndAt(content, i, scan) : null
  return past !== null && past <= end ? past : null
}

/**
 * A formula's body, the stretch of `content` from `from` to `to`, in order: its
 * text with no zero-width space (FX5 2.8), and `[start, end)` of each link in
 * it, which its reader reads as a level of its own.
 */
export function formulaBodyParts(content: string, from: number, to: number, scan: LinkScan): Array<string | [number, number]> {
  const stretch = (a: number, b: number) => content.slice(a, b).replace(ZWSP_RE, '')
  const parts: Array<string | [number, number]> = []
  let at = from
  for (let i = scan.next('[[', from); i >= 0 && i < to; ) {
    const end = linkEndWithin(content, i, to, scan)
    if (end === null) {
      i = scan.next('[[', i + 1)
      continue
    }
    parts.push(stretch(at, i), [i, end])
    at = end
    i = scan.next('[[', end)
  }
  parts.push(stretch(at, to))
  return parts
}

/**
 * `[start, end)` of each formula in the stretch of `content` from `from` to
 * `to`, read as if it stood alone, with `walks` the walks of `content`. The
 * leftmost wins: a link that starts first keeps a `{=` in its label as label
 * text, and a formula that starts first holds its links.
 */
export function formulaSpansIn(
  content: string,
  from: number,
  to: number,
  scan: LinkScan,
  walks: (end: number) => (from: number) => number,
): Array<[number, number]> {
  const closeFrom = walks(to)
  const spans: Array<[number, number]> = []
  let i = from
  while (i < to) {
    const linkEnd = linkEndWithin(content, i, to, scan)
    const close = linkEnd === null && content[i] === '{' && content[i + 1] === '=' ? closeFrom(i + 2) : -1
    const end = linkEnd ?? (close < 0 ? null : close + 1)
    if (end === null) {
      i++
      continue
    }
    if (linkEnd === null) spans.push([i, end])
    i = end
  }
  return spans
}

/**
 * Where each `{=…}` of `content` starts that `meant` doesn't hold, read as if
 * the writer had already broken the ones before it (FX5 2.4): a broken one is
 * read on from its next character, so what it held can be found too.
 */
export function strayFormulas(content: string, meant: ReadonlySet<number>): number[] {
  const scan = new LinkScan(content)
  // A broken formula is not stepped over, so every walk is kept from the first.
  const closeFrom = formulaWalks(content, scan, true)(content.length)
  const strays: number[] = []
  let i = 0
  while (i < content.length) {
    const linkEnd = linkEndWithin(content, i, content.length, scan)
    const close = linkEnd === null && content[i] === '{' && content[i + 1] === '=' ? closeFrom(i + 2) : -1
    if (close >= 0 && !meant.has(i)) strays.push(i)
    i = linkEnd ?? (close >= 0 && meant.has(i) ? close + 1 : i + 1)
  }
  return strays
}

/** `[start, end)` of each formula in a sentence `content` holds, in order (FX5 2.3, `formulaSpansIn`). */
export function inlineFormulaSpans(content: string): Array<[number, number]> {
  if (!content.includes('{=')) return []
  const scan = new LinkScan(content)
  return formulaSpansIn(content, 0, content.length, scan, formulaWalks(content, scan))
}

/** `content` with every span of `linkSpans`, and every formula in a sentence, made spaces, so no word of it reads from inside one. */
export function blankLinkSpans(content: string): string {
  const spans = [...linkSpans(content), ...inlineFormulaSpans(content)].sort((a, b) => a[0] - b[0])
  if (spans.length === 0) return content
  let out = ''
  let at = 0
  for (const [start, end] of spans) {
    // A link inside a formula is blanked with it already.
    if (end <= at) continue
    const from = Math.max(start, at)
    out += content.slice(at, from) + ' '.repeat(end - from)
    at = end
  }
  return out + content.slice(at)
}
