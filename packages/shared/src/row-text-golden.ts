// One reading of a row's text by every reader of it, in the compact form the
// golden fixture holds (#2022, `fixtures/row-text-golden.json`): what
// `linkPieces` and the other callers of `tokenize` give, `readStyled` over
// segments, and the spans `link-spans.ts` finds. The fixture was written
// before the readers were made linear, so `row-text-golden.test.ts` holds that
// they give what they gave. `scripts/row-text-golden.ts` writes it.

import { FILE_FORMULA_OPTIONS } from './formula/canonical.js'
import { blankLinkSpans, inlineFormulaSpans, linkSpans } from './link-spans.js'
import { plainInline, readStyled, type InlineSegment } from './org-inline.js'
import { contentPieces, contentToPlainText, linkPieces, storedInlineText, typedPieces } from './row-text.js'

/**
 * Texts nested deeper than the readers before #2023 could follow, which ran
 * out of stack on each. `row-text-deep.test.ts` says what each reads as.
 */
export const DEEP = {
  links: '[[id:a]['.repeat(5000) + 'x' + ']]'.repeat(5000),
  formulas: '[[id:a][{='.repeat(2000) + 'x' + '}]]'.repeat(2000),
  /** 32 KiB of each marker a span can nest with; `=` holds highlight's `==` too. */
  runs: ['*', '/', '_', '+', '='].map((mark) => mark.repeat(32 * 1024)),
}

/** A piece as its values in order, its styles one string. */
const compact = (piece: object): unknown[] => Object.entries(piece).map(([key, value]) => (key === 'em' ? (value as string[]).join(' ') : (value as unknown)))

/** What `read` gives, or the message it throws with. */
function given(read: () => unknown): unknown {
  try {
    return read()
  } catch (error) {
    // why: a throw is an answer too, which the fixture holds as its message.
    return { throws: (error as Error).message }
  }
}

/** 0 for an answer that is the text itself, which keeps the fixture small. */
const unchanged = (answer: unknown, text: string): unknown => (answer === text ? 0 : answer)

/** Every reader's answer for one text. */
export function readingOf(text: string): unknown[] {
  return [
    given(() => linkPieces(text).map(compact)),
    given(() => (text.includes('{=') ? linkPieces(text, { formulas: false }).map(compact) : null)),
    given(() => contentPieces(text).map(compact)),
    given(() => contentToPlainText(text)),
    given(() => typedPieces(text).map(compact)),
    given(() => unchanged(storedInlineText(text, FILE_FORMULA_OPTIONS), text)),
    given(() => [linkSpans(text), inlineFormulaSpans(text), unchanged(blankLinkSpans(text), text)]),
    given(() => unchanged(plainInline(text), text)),
  ]
}

/** `readStyled`'s answer for one list of segments, each a text or an atom's text in a one-item list. */
export function styledReadingOf(segments: ReadonlyArray<string | readonly [string]>): unknown {
  const read = segments.map((s): InlineSegment => (typeof s === 'string' ? { kind: 'text', text: s } : { kind: 'atom', text: s[0] }))
  return given(() => readStyled(read).map(compact))
}
