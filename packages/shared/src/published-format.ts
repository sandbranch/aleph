// The shape of what is published (docs/formats/signed-block.md): a block's
// body, a signed block, a change's envelope and a profile card, checked with no key. Each
// function answers a sentence for every rule a value breaks, naming the
// field, and an empty list when it is well formed. Whose a signature is, and
// what a statement or a grant holds, are `@aleph/identity`'s to check. A
// field this version does not know is let through, since the signature covers
// it and a later version may mean something by it.

import {
  deepProblems,
  grantProblems,
  HEX_64,
  ID,
  idSentence,
  isObj,
  LONE_SURROGATE,
  matches,
  outerProtoProblems,
  proofProblems,
  WORD,
  type Obj,
} from './signed-shape.js'
import { timeOf } from './stamp.js'
import { BLOCK_VERSION, PROFILE_NAME_CHARS } from './types/published.js'
import { CONTROL, DEFAULT_IGNORABLE, FORMAT, LINE_SEPARATOR, PARAGRAPH_SEPARATOR, PRIVATE_USE, UNASSIGNED, WHITE_SPACE } from './unicode-17.js'

const ROOM = /^[A-Za-z0-9-]{1,80}$/
const TIMES = ['created_at', 'updated_at', 'published_at'] as const

/**
 * The Unicode version whose character data the name's rules read. It comes from the table in
 * `unicode-17.ts` and never from the engine, so every reader refuses the same names. NFC is
 * the one thing still read from the engine, and Unicode's stability policy keeps the NFC form
 * of assigned characters the same in every later version.
 */
export const NAME_RULES_UNICODE = '17.0'

/** A table's ranges as the body of a character class, for a regular expression with the `u` flag. */
const classOf = (ranges: string): string =>
  ranges
    .trim()
    .split(/\s+/)
    .map((range) =>
      range
        .split('-')
        .map((hex) => `\\u{${hex}}`)
        .join('-'),
    )
    .join('')

const WHITE = classOf(WHITE_SPACE)
/** Control and format characters, and the line and paragraph separators. */
const NOT_SHOWN = [CONTROL, FORMAT, LINE_SEPARATOR, PARAGRAPH_SEPARATOR].map(classOf).join('')
const JOINERS = '\\u200C\\u200D'
const SELECTORS = '\\u{FE00}-\\u{FE0F}\\u{E0100}-\\u{E01EF}'

/**
 * A control or format character (among them the direction marks and overrides, the zero-width
 * space and the byte-order mark), or a line or paragraph separator. The two joiners (U+200C and
 * U+200D) are format characters that emoji and some scripts need, so `LOOSE_JOINER` judges them
 * by what stands on either side.
 */
const HIDDEN = new RegExp(`(?![${JOINERS}])[${NOT_SHOWN}]`, 'u')
/** A joiner with no visible character on one of its sides: at an end of the name, or beside white space, a control or format character, a separator or another joiner. */
const LOOSE_JOINER = new RegExp(`(?<=^|[${WHITE}${NOT_SHOWN}])[${JOINERS}]|[${JOINERS}](?=$|[${WHITE}${NOT_SHOWN}])`, 'u')
/**
 * A character that shows as nothing: one Unicode calls default ignorable (the Hangul fillers and
 * the combining grapheme joiner among them), or one of three it doesn't call so: the blank braille
 * pattern (U+2800), the Khitan small script filler (U+16FE4) and the musical null notehead
 * (U+1D159). A name made of them would be blank on screen. `HIDDEN` refuses the control and format
 * ones, and `LOOSE_SELECTOR` judges the variation selectors by what stands before them.
 */
const BLANK = new RegExp(`(?![${NOT_SHOWN}${SELECTORS}])[${classOf(DEFAULT_IGNORABLE)}\\u2800\\u{16FE4}\\u{1D159}]`, 'u')
/**
 * A flag written as an emoji tag sequence: the black flag, the tag characters that spell
 * `gbeng`, `gbsct` or `gbwls` (England, Scotland and Wales, the three Unicode recommends for
 * general use) and the cancel tag. Any other sequence shows as a plain black flag on most
 * platforms, so it would carry text nobody sees. The tag characters are format characters, so
 * `HIDDEN` reads a name with each of these sequences cut back to its black flag, and refuses a
 * tag character anywhere else.
 */
const FLAG_TAGS = /\u{1F3F4}\u{E0067}\u{E0062}(?:\u{E0065}\u{E006E}\u{E0067}|\u{E0073}\u{E0063}\u{E0074}|\u{E0077}\u{E006C}\u{E0073})\u{E007F}/gu
/**
 * A variation selector with no visible character directly before it: at the start of the name, or
 * after white space, a joiner, the cancel tag that ends a flag or another selector. An emoji such
 * as a red heart, and some ideographs, need the selector after them. Any other unseen character
 * before one has its own rule.
 */
const LOOSE_SELECTOR = new RegExp(`(?<=^|[${WHITE}${JOINERS}\\u{E007F}${SELECTORS}])[${SELECTORS}]`, 'u')
/** A code point that Unicode 17.0 assigns no character, which a later version may give one that any rule above would judge. */
const UNASSIGNED_CHARACTER = new RegExp(`[${classOf(UNASSIGNED)}]`, 'u')
/** A private-use character: Unicode gives it no meaning, so one font draws a box, another a logo and another nothing. */
const PRIVATE_USE_CHARACTER = new RegExp(`[${classOf(PRIVATE_USE)}]`, 'u')
/** White space by Unicode's own list, at a name's start or end. */
const WHITE_AT_EDGE = new RegExp(`^[${WHITE}]|[${WHITE}]$`, 'u')
const WHITE_TWICE = new RegExp(`[${WHITE}]{2}`, 'u')
/** The @, and the two characters that look like it: the small one (U+FE6B) and the fullwidth one (U+FF20). */
const AT_SIGN = /[@\uFE6B\uFF20]/u

/** The list at `at` when it is one that holds something, else its problem and no items. */
function filledList(value: unknown, at: string, out: string[]): unknown[] {
  if (!Array.isArray(value)) out.push(`${at} is not a list`)
  else if (value.length === 0) out.push(`${at} is an empty list, which is left out instead`)
  else return value as unknown[]
  return []
}

function childrenProblems(children: unknown, at: string, out: string[]): void {
  const seen = new Set<unknown>()
  for (const [i, id] of filledList(children, at, out).entries()) {
    if (!matches(id, ID)) out.push(idSentence(id, `${at}[${i}]`, 'is not an id'))
    else if (seen.has(id)) out.push(`${at}[${i}] is a child listed twice`)
    seen.add(id)
  }
}

function valueProblems(value: unknown, at: string, out: string[]): void {
  if (!isObj(value)) {
    out.push(`${at} is not an object`)
    return
  }
  if (!matches(value['type'], WORD)) out.push(`${at}.type is not a lowercase word of at most 32 characters`)
  if (typeof value['raw'] !== 'string') out.push(`${at}.raw is not a string`)
  if (value['refBlockId'] !== undefined && !matches(value['refBlockId'], ID)) out.push(idSentence(value['refBlockId'], `${at}.refBlockId`, 'is not an id'))
}

function propertyProblems(property: unknown, at: string, out: string[]): void {
  if (!isObj(property)) {
    out.push(`${at} is not an object`)
    return
  }
  if (typeof property['name'] !== 'string' || property['name'] === '') out.push(`${at}.name is not a name`)
  for (const [i, value] of filledList(property['values'], `${at}.values`, out).entries()) valueProblems(value, `${at}.values[${i}]`, out)
}

/** A block's body, its fields named after `prefix` (empty, or `block.` inside a signed block). */
function bodyProblems(block: Obj, prefix: string, out: string[]): void {
  if (block['v'] !== BLOCK_VERSION) out.push(`${prefix}v is not ${BLOCK_VERSION}`)
  if (!matches(block['id'], ID)) out.push(idSentence(block['id'], `${prefix}id`, 'is not 1 to 128 characters from 0-9 A-Z a-z . _ : -'))
  if (!matches(block['author'], HEX_64)) out.push(`${prefix}author is not 64 lowercase hex characters`)
  if (typeof block['content'] !== 'string') out.push(`${prefix}content is not a string`)
  if (block['kind'] !== undefined && !matches(block['kind'], WORD)) out.push(`${prefix}kind is not a lowercase word of at most 32 characters`)
  if (block['children'] !== undefined) childrenProblems(block['children'], `${prefix}children`, out)
  if (block['properties'] !== undefined) {
    const at = `${prefix}properties`
    for (const [i, property] of filledList(block['properties'], at, out).entries()) propertyProblems(property, `${at}[${i}]`, out)
  }
  for (const name of TIMES) {
    if (timeOf(block[name]) === null) out.push(`${prefix}${name} is not a time such as 2026-12-23T10:15:00Z`)
  }
  deepProblems(block, prefix.replace(/\.$/, ''), out)
}

/**
 * The name's rules (the plan's section 4.10), each with its own sentence, the field named
 * by `at`. A name is text a person reads beside a handle, so none can hide a character,
 * look like a handle, or be spelled two ways that look the same.
 */
function nameProblems(name: unknown, at: string, out: string[]): void {
  if (typeof name !== 'string') {
    out.push(`${at} is not a string`)
    return
  }
  // Counted in code points, as the rule is written, so an emoji outside the basic plane
  // counts once; a string's iterator walks code points, and its length counts UTF-16 units.
  let chars = 0
  for (const _point of name) chars++
  if (chars < 1 || chars > PROFILE_NAME_CHARS) out.push(`${at} is not 1 to ${PROFILE_NAME_CHARS} characters`)
  if (name.normalize('NFC') !== name) out.push(`${at} is not in Unicode's NFC form, which the app writes`)
  if (LONE_SURROGATE.test(name)) out.push(`${at} holds half of a surrogate pair, which is not well-formed text`)
  if (UNASSIGNED_CHARACTER.test(name)) out.push(`${at} holds a character that Unicode ${NAME_RULES_UNICODE} leaves unassigned`)
  if (PRIVATE_USE_CHARACTER.test(name)) out.push(`${at} holds a private-use character, which each font draws its own way`)
  if (HIDDEN.test(name.replace(FLAG_TAGS, '\u{1F3F4}'))) out.push(`${at} holds a control or format character, or a line or paragraph separator`)
  if (LOOSE_JOINER.test(name)) out.push(`${at} holds a zero-width joiner or non-joiner that is not between two visible characters`)
  if (BLANK.test(name) || LOOSE_SELECTOR.test(name)) out.push(`${at} holds a character that shows as nothing`)
  if (WHITE_AT_EDGE.test(name)) out.push(`${at} starts or ends with white space`)
  if (WHITE_TWICE.test(name)) out.push(`${at} holds two white-space characters in a row`)
  if (AT_SIGN.test(name)) out.push(`${at} holds an @, which would make it look like a handle`)
}

/** What is wrong with `name` as the name on a profile card; empty when every reader shows it. */
export function profileNameProblems(name: unknown): string[] {
  const out: string[] = []
  nameProblems(name, 'name', out)
  return out
}

/** What is wrong with `value` as a published block's body; empty when it is one. */
export function publishedBlockProblems(value: unknown): string[] {
  if (!isObj(value)) return ['the block is not an object']
  const out: string[] = []
  bodyProblems(value, '', out)
  return out
}

/** What is wrong with `value` as a signed block; empty when its shape is one. No signature is checked. */
export function signedBlockProblems(value: unknown): string[] {
  if (!isObj(value)) return ['the signed block is not an object']
  const out: string[] = []
  const block = value['block']
  if (isObj(block)) bodyProblems(block, 'block.', out)
  else out.push('block is not an object')
  proofProblems(value, out)
  if (value['grant'] !== undefined) grantProblems(value['grant'], out)
  outerProtoProblems(value, 'block', out, 'the signed block')
  return [...new Set(out)]
}

/** What is wrong with `value` as a change's signed envelope; empty when its shape is one. No signature is checked. */
export function signedChangeProblems(value: unknown): string[] {
  if (!isObj(value)) return ['the signed change is not an object']
  const out: string[] = []
  const change = value['change']
  if (isObj(change)) {
    // A change carries the format's one version, as a block does.
    if (change['v'] !== BLOCK_VERSION) out.push(`change.v is not ${BLOCK_VERSION}`)
    if (!matches(change['room'], ROOM)) out.push('change.room is not 1 to 80 letters, digits and hyphens')
    if (!matches(change['author'], HEX_64)) out.push('change.author is not 64 lowercase hex characters')
    if (!matches(change['digest'], HEX_64)) out.push('change.digest is not 64 lowercase hex characters')
    deepProblems(change, 'change', out)
  } else out.push('change is not an object')
  proofProblems(value, out)
  outerProtoProblems(value, 'change', out, 'the signed change')
  return [...new Set(out)]
}

/** What is wrong with `value` as a signed profile card; empty when its shape is one. No signature is checked. */
export function signedProfileProblems(value: unknown): string[] {
  if (!isObj(value)) return ['the signed profile is not an object']
  const out: string[] = []
  const profile = value['profile']
  if (isObj(profile)) {
    // A card carries the format's one version, as a block does.
    if (profile['v'] !== BLOCK_VERSION) out.push(`profile.v is not ${BLOCK_VERSION}`)
    if (!matches(profile['author'], HEX_64)) out.push('profile.author is not 64 lowercase hex characters')
    // An absent name says the author shows none; a null one says nothing the format knows.
    if (profile['name'] !== undefined) nameProblems(profile['name'], 'profile.name', out)
    if (timeOf(profile['issued_at']) === null) out.push('profile.issued_at is not a time such as 2026-12-23T10:15:00Z')
    deepProblems(profile, 'profile', out)
  } else out.push('profile is not an object')
  proofProblems(value, out)
  if (value['grant'] !== undefined) grantProblems(value['grant'], out)
  outerProtoProblems(value, 'profile', out, 'the signed profile')
  return [...new Set(out)]
}
