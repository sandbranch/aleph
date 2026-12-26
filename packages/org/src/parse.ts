// org text -> OrgBlock[]
//
// A faithful port of the Rust `parse` (src-tauri/src/org/mod.rs:2227): a flat,
// single-pass, line-oriented scanner. No tree, and no org features beyond
// headings, property drawers and body lines, which are a block's note (O6).
//
// WHY A SCANNER RATHER THAN uniorg's AST. Aleph's format is a strict subset of
// org with deliberately stricter rules, and `uniorg-parse` diverges from the
// Rust in four measured ways (probed 2026-09-11):
//
//   | Construct                      | Rust            | uniorg          |
//   |--------------------------------|-----------------|-----------------|
//   | indented `:PROPERTIES:`        | ignored         | accepted        |
//   | drawer before the first heading| discarded       | attached to it  |
//   | bare `***` (no trailing space) | empty heading   | dropped         |
//   | drawer with no `:END:`         | entries kept    | dropped         |
//
// Two of those corrupt data: attaching a stray drawer gives a block an `:ID:`
// that is not its own, and dropping a stars-only heading reparents its whole
// subtree. uniorg exposes no source positions from `.parse()`, so guarding
// them requires a raw line scan regardless — i.e. this function. uniorg is
// retained as a test-only cross-check (see uniorg-crosscheck.test.ts) and as
// the spike's oracle, where it earns its place.
//
// None of the four divergences is live in the corpus: across all five real
// files every drawer is balanced and at column zero, and there are no
// stars-only headings without a trailing space.
//
// Since 2026-09-28 the scanner also reads what Emacs writes into a file
// (`docs/plans/emacs-org-file.md`, changes 1–3): an indented drawer directly
// under a heading (`org-adapt-indentation`) is the block's drawer, where one
// anywhere else is still note text; `:END:` closes only the property drawer,
// so a `:LOGBOOK:` drawer stays whole in the note; `SCHEDULED:` and
// `DEADLINE:` on the planning line are kept; and the lines before the first
// heading are the file's preamble (`parsePreamble`).

import { parseInverseFor, parsePartOfFor } from './tag-field-settings.js'
import { parseAliases } from './aliases.js'
import { readHeadingLine } from './heading-line.js'
import { normalizeNote, unescapeNoteLine } from './note.js'
import { isSrcEnd, readSrcBegin, readSrcLine } from './src-block.js'
import { isQuoteBegin, isQuoteEnd, joinQuoteLines } from './quote-block.js'
import { createdOfId, parseCreatedValue, parseOrgLocalTimestamp } from './timestamp.js'
import { plainOrgBlock, PROPERTIES_KIND, RESERVED_KEYS, type OrgBlock } from './types.js'
import { foldPropertiesOutlines } from './properties-outline.js'
import { CODE_KIND, present, QUOTE_KIND, unescapeOrgLabel } from '@aleph/shared'
import { scanHeadings } from './cut.js'

/**
 * Rust's `str::lines()`: split on \n, drop one trailing \r per line, and do
 * NOT yield a final empty element when the input ends with \n.
 * JS `split('\n')` differs on that last point.
 */
function rustLines(content: string): string[] {
  const parts = content.split('\n')
  if (parts.length > 0 && parts[parts.length - 1] === '') parts.pop()
  return parts.map(l => (l.endsWith('\r') ? l.slice(0, -1) : l))
}

/** Rust's `trim_end()` — Unicode whitespace. A `\s+$` pattern is tried from each space of a long run, which costs its square (#2024). */
function trimEnd(s: string): string {
  return s.trimEnd()
}

/** Rust's `trim_start()`. */
function trimStart(s: string): string {
  return s.replace(/^\s+/u, '')
}

/** A heading line: stars, then a space or nothing. */
function isHeading(t: string): boolean {
  if (!t.startsWith('*')) return false
  let stars = 0
  while (stars < t.length && t[stars] === '*') stars++
  return stars === t.length || t[stars] === ' '
}

/**
 * The lines before the first heading (`#+title:`, `#+startup:`, a `-*-`
 * line), as the file holds them, each ending in a newline. They belong to no
 * block, so the writer puts them back first. Empty when there are none, or
 * only blank lines.
 */
export function parsePreamble(content: string): string {
  const lines: string[] = []
  for (const line of rustLines(content)) {
    if (isHeading(trimEnd(line))) break
    lines.push(line)
  }
  if (lines.every(l => l.trim() === '')) return ''
  return lines.map(l => `${l}\n`).join('')
}

const PLANNING_ENTRY = /(CLOSED|SCHEDULED|DEADLINE):\s*(\[[^\]]*\]|<[^>]*>)/gu

/**
 * Org's planning line, directly under the heading: `CLOSED:`, `SCHEDULED:`
 * and `DEADLINE:`, each with its timestamp, and nothing else on the line.
 * `CLOSED:` is a done task's time (O8b); the others are kept as written, for
 * Emacs's agenda. Null for a line that is not one, or whose `CLOSED:` time
 * doesn't read, so it stays note text as before.
 */
function parsePlanning(line: string, zone: string): { closedAt: number | null; planning: string | null } | null {
  if (!/^(CLOSED|SCHEDULED|DEADLINE): /u.test(line)) return null
  if (line.replace(PLANNING_ENTRY, '').trim() !== '') return null
  let closedAt: number | null = null
  const kept: string[] = []
  for (const [, keyword, stamp] of line.matchAll(PLANNING_ENTRY)) {
    if (keyword === 'CLOSED') {
      closedAt = parseOrgLocalTimestamp(present(stamp), zone)
      if (closedAt === null) return null
    } else {
      kept.push(`${String(keyword)}: ${String(stamp)}`)
    }
  }
  return { closedAt, planning: kept.length > 0 ? kept.join(' ') : null }
}

/**
 * What the parser reads of a heading beside its block, until the next
 * heading: the note's lines, the planning line, the code block and the quote.
 */
interface Reading {
  noteLines: string[]
  /** Lines read since the heading, to spot a planning line right under it. */
  bodyLines: number
  /** The first of those was the planning line. */
  planningRead: boolean
  /**
   * A code block's source block (C3): the begin line's indent while inside
   * it, null outside. Only a `:KIND: code` heading's first one is read.
   */
  srcIndent: string | null
  /** The source block was read, so a later one is note text. */
  srcRead: boolean
  codeLines: string[]
  /**
   * A quote block's Org quote block (MD2): open while inside it. Only a
   * `:KIND: quote` heading's first one is read.
   */
  quoteOpen: boolean
  /** The quote block was read, so a later one is note text. */
  quoteRead: boolean
  quoteLines: string[]
}

function emptyReading(): Reading {
  return {
    noteLines: [],
    bodyLines: 0,
    planningRead: false,
    srcIndent: null,
    srcRead: false,
    codeLines: [],
    quoteOpen: false,
    quoteRead: false,
    quoteLines: [],
  }
}


/** `:KIND:`-style fields coerce the empty string to null. */
function emptyToNull(v: string): string | null {
  const s = v.trim()
  return s === '' ? null : s
}

/**
 * The blocks of `content`, a node's Properties outline read into its values
 * (`foldPropertiesOutlines`, docs/plans/fields-as-rows.md).
 */
export function parse(content: string, zone: string): OrgBlock[] {
  return foldPropertiesOutlines(parseLines(content, zone))
}

type TextKey =
  | 'propValuesMode' | 'propSetBy' | 'propDefault' | 'propInverse' | 'kind' | 'clipPlace' | 'clipDocument'
  | 'origin' | 'changedBy' | 'madeAt' | 'geo' | 'radius' | 'role' | 'queryJson' | 'trailFrom' | 'trailTo'
  | 'viewSort' | 'viewGroup' | 'viewFilter' | 'viewWhere' | 'viewShow' | 'viewLayout' | 'viewPicture' | 'templateTag' | 'templateSourceId'
  | 'viewNumbered'
  | 'propertyOf' | 'color' | 'icon' | 'cover' | 'builtHash' | 'textBy'

/**
 * The drawer keys whose value is a string, or null when empty, written as it
 * stands: each names the field it fills. The values' meanings are in
 * `types.ts` and the plans it cites (T7, FD4, MD2, TQ3, V1 and the rest).
 */
const TEXT_KEYS: Readonly<Record<string, TextKey>> = {
  ':VALUES:': 'propValuesMode',
  ':SET_BY:': 'propSetBy',
  ':DEFAULT:': 'propDefault',
  ':INVERSE:': 'propInverse',
  ':KIND:': 'kind',
  ':NOTER_PAGE:': 'clipPlace',
  ':NOTER_DOCUMENT:': 'clipDocument',
  ':ORIGIN:': 'origin',
  ':CHANGED_BY:': 'changedBy',
  ':MADE_AT:': 'madeAt',
  ':GEO:': 'geo',
  ':RADIUS:': 'radius',
  ':ALEPH_ROLE:': 'role',
  ':QUERY:': 'queryJson',
  ':FROM:': 'trailFrom',
  ':TO:': 'trailTo',
  ':SORT:': 'viewSort',
  ':GROUP:': 'viewGroup',
  ':FILTER:': 'viewFilter',
  ':FILTER_QUERY:': 'viewWhere',
  ':SHOW:': 'viewShow',
  // How the list lays its rows out (docs/plans/document-view.md).
  ':LAYOUT:': 'viewLayout',
  // Where a card's picture comes from (docs/plans/page-icons-and-covers.md).
  ':CARD_PICTURE:': 'viewPicture',
  // The rows under the list show their numbers (docs/plans/numbered-rows.md).
  ':NUMBERED:': 'viewNumbered',
  // A node's icon and cover (docs/plans/page-icons-and-covers.md).
  ':ICON:': 'icon',
  ':COVER:': 'cover',
  ':TEMPLATE_TAG:': 'templateTag',
  ':TEMPLATE_SOURCE:': 'templateSourceId',
  ':PROPERTY:': 'propertyOf',
  // A tag block's colour (docs/plans/tag-colours.md). Reserved, so it needs
  // its own arm: the generic branch drops a reserved key it has no arm for.
  ':COLOR:': 'color',
  // A built row's heading hash and what builds it, and a tag's text formula
  // (docs/plans/built-text.md, D5).
  ':BUILT:': 'builtHash',
  ':TEXT_BY:': 'textBy',
}

const words = (v: string): string[] => v.trim().split(/\s+/u).filter(x => x.length > 0)

/** The other drawer keys: each reads its value its own way. */
const DRAWER_READERS: Readonly<Record<string, (cur: OrgBlock, v: string, zone: string, whole: string) => void>> = {
  ':ID:': (cur, v) => { cur.id = v.trim() },
  ':CREATED:': (cur, v, zone) => { cur.createdAt = parseCreatedValue(v, zone) },
  ':UPDATED:': (cur, v, zone) => { cur.updatedAt = parseCreatedValue(v, zone) },
  // When a repeating task was last done (DT3), as Emacs writes it.
  ':LAST_REPEAT:': (cur, v, zone) => { cur.lastRepeat = parseOrgLocalTimestamp(v, zone) },
  // When it went to the trash, in the trash file (EA4).
  ':TRASHED:': (cur, v, zone) => { cur.trashedAt = parseCreatedValue(v, zone) },
  // A place it held, the trash file's too.
  ':TRASHED_FROM:': (cur, v) => { cur.trashedFrom.push(v.trim()) },
  ':TRASHED_FROM+:': (cur, v) => { cur.trashedFrom.push(v.trim()) },
  // What a Delete everywhere made plain, the trash file's too
  // (docs/plans/restore-puts-links-back.md): a row's text is kept whole, the
  // spaces it ends in included, so the line is read before its end is
  // trimmed, and only the one space after the key goes.
  ':TRASHED_MENTION:': (cur, _v, _zone, whole) => { cur.trashedMentions.push(afterKeySpace(whole)) },
  ':TRASHED_MENTION+:': (cur, _v, _zone, whole) => { cur.trashedMentions.push(afterKeySpace(whole)) },
  ':TRASHED_VALUE:': (cur, _v, _zone, whole) => { cur.trashedValues.push(afterKeySpace(whole)) },
  ':TRASHED_VALUE+:': (cur, _v, _zone, whole) => { cur.trashedValues.push(afterKeySpace(whole)) },
  // The row and the field a value's node left: ids and a key alone.
  ':TRASHED_FIELD:': (cur, v) => { cur.trashedField = v.trim() },
  // A value's own label on the node its holder writes in full (backlog
  // #1862), escaped as a link's label is, and read whole as one.
  ':VALUE_LABEL:': (cur, _v, _zone, whole) => { cur.valueLabel = unescapeOrgLabel(afterKeySpace(whole)) },
  // The node's other names (docs/plans/other-names.md).
  ':ALIASES:': (cur, v) => { cur.aliases = parseAliases(v) },
  ':TYPE:': (cur, v) => { cur.propType = v.trim() },
  // Strict equality with the literal "true": absent means true (applied by
  // the caller), but any other value means false.
  ':MULTI:': (cur, v) => { cur.propMulti = v.trim() === 'true' },
  // Mirror of :MULTI:, with the opposite default. Absent means true
  // (applied by the caller); anything that is not the literal "false" is
  // true, so a typo leaves the suggestions on.
  ':SUGGEST:': (cur, v) => { cur.propSuggest = v.trim() !== 'false' },
  // A holder is part of its value (docs/plans/part-of-and-inverse.md).
  ':PART_OF:': (cur, v) => { cur.propPartOf = v.trim() === 't' },
  // An empty value takes the row above's (docs/plans/field-from-parent.md).
  ':FROM_PARENT:': (cur, v) => { cur.propFromParent = v.trim() === 't' },
  // Anything but `day` or `time` is the default, so a typo shows everything.
  ':DATE_SHOW:': (cur, v) => { const w = v.trim(); cur.propDateShow = w === 'day' || w === 'time' ? w : 'both' },
  // A heading per tag that differs from the field's (docs/plans/inverse-by-tag.md).
  ':INVERSE_FOR:': (cur, v) => { cur.propInverseFor = parseInverseFor(v) },
  ':PART_OF_FOR:': (cur, v) => { cur.propPartOfFor = parsePartOfFor(v) },
  // Whitespace-separated drawer keys, on the Fields container. `required` is
  // per-TAG, so the container is its natural scope.
  ':REQUIRED:': (cur, v) => { cur.requiredIds = words(v) },
  // The tag fields taken off this block, by their drawer keys
  // (docs/plans/p3-tag-changes-without-a-row-per-block.md).
  ':HIDDEN:': (cur, v) => { cur.hiddenKeys = words(v) },
  // The Template rows taken out of this block, as links to them
  // (docs/plans/template-rows-you-delete.md).
  ':TEMPLATE_DELETED:': (cur, v) => { cur.templateDeleted = [...v.matchAll(/\[\[id:([^\]\s]+)\]/gu)].map(m => present(m[1])) },
  ':QUIET:': (cur, v) => { cur.quiet = v.trim() === 't' },
  // A tag block's "New clippings" setting (Settings > PDFs).
  ':CLIPPINGS:': (cur, v) => { cur.tagClippings = v.trim() === 'on' },
  // A tag block's task setting (docs/plans/t9-tag-driven-tasks.md).
  ':TASK:': (cur, v) => { taskOf(cur).mode = emptyToNull(v) },
  ':TASK_FIELD:': (cur, v) => { taskOf(cur).field = emptyToNull(v) },
  ':TASK_DONE:': (cur, v) => { taskOf(cur).done = emptyToNull(v) },
  ':TASK_TODO:': (cur, v) => { taskOf(cur).todo = emptyToNull(v) },
  // The tag a tag block's new children take (Properties & tags).
  ':CHILDREN:': (cur, v) => { cur.tagChildren = emptyToNull(v.trim().split(/\s+/u)[0] ?? '') },
  // The tags a tag block extends (docs/plans/t7-tag-inheritance.md).
  ':EXTENDS:': (cur, v) => { cur.extends = words(v) },
  // A built row's typed text (docs/plans/built-text.md, D5): a key with
  // nothing after it is an empty typed text, so `emptyToNull` can't read it.
  // Every space and tab before the value goes, as Org reads a property: Emacs
  // pads a value it sets to a column (`org-property-format`), so
  // `:TEXT:     Kickoff` is "Kickoff". A line's end is trimmed before this,
  // so the file holds no typed text that begins or ends in spaces
  // (docs/plans/built-text.md, stage 3).
  ':TEXT:': (cur, v) => { cur.typedText = v.replace(/^[ \t]+/u, '') },
}

/** A drawer value with the one space after its key taken off, and nothing else. */
function afterKeySpace(v: string): string {
  return v.startsWith(' ') ? v.slice(1) : v
}

function taskOf(cur: OrgBlock): NonNullable<OrgBlock['tagTask']> {
  return (cur.tagTask ??= { mode: null, field: null, done: null, todo: null })
}

/**
 * A property-drawer line, read without its indent, applied to `cur`.
 * `whole` is the line with its end kept, for the readers that keep a text
 * whole (`:TRASHED_MENTION:`).
 */
function readDrawerLine(cur: OrgBlock, t: string, zone: string, whole: string = t): void {
  // A line with no second ':' is dropped, as is anything not starting with ':'.
  if (!t.startsWith(':')) return
  const colon = t.indexOf(':', 1)
  if (colon === -1) return
  const key = t.slice(0, colon + 1)
  const value = t.slice(colon + 1)
  const textKey = Object.hasOwn(TEXT_KEYS, key) ? TEXT_KEYS[key] : undefined
  if (textKey !== undefined) {
    cur[textKey] = emptyToNull(value)
    return
  }
  const reader = Object.hasOwn(DRAWER_READERS, key) ? DRAWER_READERS[key] : undefined
  if (reader !== undefined) {
    reader(cur, value, zone, whole.slice(colon + 1))
    return
  }
  // `:key+:` adds a value to `key`, as in Org: Aleph writes a field's later
  // values that way. A plain repeat, as typed in Emacs, is another value too.
  const written = t.slice(1, colon)
  const name = written.endsWith('+') ? written.slice(0, -1) : written
  if (name.length > 0 && !RESERVED_KEYS.includes(name)) cur.properties.push([name, value.trim()])
}

/** Settles a block's content, note and times from what was read under its heading. */
function finishBlock(cur: OrgBlock, read: Reading): void {
  // A code block's content is its code (C3). Text on its heading, which
  // only Emacs writes, opens the note; a code heading with no source block
  // keeps its heading text as the code.
  const isCode = cur.kind === CODE_KIND && read.srcRead
  // A quote block's content is its passage (MD2), the same way.
  const isQuote = cur.kind === QUOTE_KIND && read.quoteRead
  const noteLines = (isCode || isQuote) && cur.content !== '' ? [cur.content, ...read.noteLines] : read.noteLines
  if (isCode) cur.content = read.codeLines.join('\n')
  else if (isQuote) cur.content = joinQuoteLines(read.quoteLines)
  if (!isCode) cur.codeHeader = null
  if (cur.kind !== QUOTE_KIND) cur.clipPlace = null
  // With no `:CREATED:`, the time its id holds (EA12c).
  cur.createdAt ??= cur.id === null ? null : createdOfId(cur.id)
  cur.note = normalizeNote(noteLines.join('\n'))
}

/** A body line under a heading that is no drawer line: a source or quote block's opening, or the note. */
function readBodyLine(cur: OrgBlock, read: Reading, t: string): void {
  // A code heading's first source block is its code (C3).
  const begin = cur.kind === CODE_KIND && !read.srcRead ? readSrcBegin(t) : null
  if (begin !== null) {
    read.srcIndent = begin.indent
    read.srcRead = true
    cur.codeHeader = begin.header
    return
  }
  // A quote heading's first quote block is its passage (MD2).
  if (cur.kind === QUOTE_KIND && !read.quoteRead && isQuoteBegin(t)) {
    read.quoteOpen = true
    read.quoteRead = true
    return
  }
  // Anything else under a heading is its note (O6). Lines before the
  // first heading belong to no block and are dropped.
  read.noteLines.push(unescapeNoteLine(t))
}

/** The star count of a heading line, or 0 when `t` is no heading: a line of only stars is a valid heading with empty content. */
function headingStars(t: string): number {
  let stars = 0
  while (stars < t.length && t[stars] === '*') stars++
  return stars === t.length || t[stars] === ' ' ? stars : 0
}

/** Org's planning line (O8b), read into `cur`; false when `t` is none. */
function readPlanning(cur: OrgBlock, read: Reading, t: string, zone: string): boolean {
  const planning = parsePlanning(trimStart(t), zone)
  if (planning === null) return false
  cur.closedAt = planning.closedAt
  cur.planning = planning.planning
  read.planningRead = true
  read.bodyLines += 1
  return true
}

/**
 * A line inside a code block's source block or a quote block, taken into
 * `read`; false when it is neither inside one nor a line either holds.
 */
function readInsideBlock(read: Reading, line: string, t: string): boolean {
  // Inside a code block's source block, every line is code until
  // `#+end_src`, written as typed: no drawer, no planning line, no note.
  // A heading still ends it, as it ends any block in Org: the writer's
  // comma escape keeps a line of code from reading as one.
  if (read.srcIndent !== null && !isHeading(t)) {
    if (isSrcEnd(t)) read.srcIndent = null
    else read.codeLines.push(readSrcLine(line, read.srcIndent))
    return true
  }
  // Inside a quote block's quote block (MD2), every line is the passage
  // until `#+end_quote`; a heading still ends it.
  if (read.quoteOpen && !isHeading(t)) {
    if (isQuoteEnd(t)) read.quoteOpen = false
    else read.quoteLines.push(t)
    return true
  }
  return false
}

/** Whether the next body line sits right under the heading, or under its planning line. */
function isUnderHeading(read: Reading): boolean {
  return read.bodyLines === (read.planningRead ? 1 : 0)
}

/** The blocks of `content` as its lines write them. */
function parseLines(content: string, zone: string): OrgBlock[] {
  const blocks: OrgBlock[] = []
  let cur = plainOrgBlock('', 0)
  let read = emptyReading()
  let inProps = false
  let hasBlock = false

  const push = (): void => {
    finishBlock(cur, read)
    blocks.push(cur)
  }

  for (const line of rustLines(content)) {
    const t = trimEnd(line)

    if (hasBlock && readInsideBlock(read, line, t)) continue

    if (t.startsWith('*')) {
      const stars = headingStars(t)
      if (stars > 0) {
        // Blocks are emitted on the NEXT heading, so each owns the drawer
        // lines that followed its own heading. Emitting on the heading itself
        // would shift every block's drawer by one.
        if (hasBlock) push()

        const { content: headingContent, task, tags } = readHeadingLine(line.slice(stars))
        cur = plainOrgBlock(headingContent, stars, task)
        cur.tags = tags
        read = emptyReading()
        inProps = false
        hasBlock = true
        continue
      }
    }

    // Org's planning line (O8b): only directly under the heading, indented
    // or not. Anywhere else it is note text.
    if (hasBlock && read.bodyLines === 0 && readPlanning(cur, read, t, zone)) continue
    // Where the drawer goes: right under the heading, or its planning line.
    const underHeading = hasBlock && isUnderHeading(read)
    if (hasBlock) read.bodyLines += 1
    // A drawer line, read without the indent Emacs gives it.
    const d = trimStart(t)

    // A drawer at column zero opens anywhere, as it always has; an indented
    // one only right under the heading (Emacs's `org-adapt-indentation`).
    // Anywhere else an indented `:PROPERTIES:` is note text.
    if (t === ':PROPERTIES:' || (underHeading && d === ':PROPERTIES:')) {
      inProps = true
    } else if (inProps && d === ':END:') {
      // Only the property drawer's `:END:`. Any other, a `:LOGBOOK:`
      // drawer's say, is note text, and the drawer stays whole there.
      inProps = false
    } else if (inProps) {
      // The chain reads the line without its indent.
      readDrawerLine(cur, d, zone, trimStart(line))
    } else if (hasBlock) {
      readBodyLine(cur, read, t)
    }
  }

  if (hasBlock) push()
  return blocks
}

/**
 * Whether one heading's own lines, `text`, read as a Properties node
 * (`isPropertiesNode`: the marker `:KIND: properties` and no `:ID:`), when
 * they are the shape Aleph writes one in: the heading line, its drawer
 * opening on the next line, every line of it a key at column zero, and its
 * `:END:` the last line. For those lines `parseLines` reads nothing but the
 * drawer, so its kind and id are the last `:KIND:` and `:ID:` keys there.
 * Null for any other shape, which only the parser can answer (backlog
 * #1654). The read in part asks this of every heading holding `:KIND:`
 * before it parses one (backlog #1974: a Library month holds thousands).
 */
export function propertiesHeadingAsWritten(text: string): boolean | null {
  const lines = rustLines(text)
  const last = lines.length - 1
  if (last < 2 || headingStars(trimEnd(present(lines[0]))) === 0) return null
  if (trimEnd(present(lines[1])) !== ':PROPERTIES:' || trimEnd(present(lines[last])) !== ':END:') return null
  let kind: string | null = null
  let id = false
  for (let i = 2; i < last; i++) {
    const t = trimEnd(present(lines[i]))
    if (!t.startsWith(':') || t === ':END:') return null
    const colon = t.indexOf(':', 1)
    if (colon === -1) continue
    const key = t.slice(0, colon + 1)
    if (key === ':KIND:') kind = emptyToNull(t.slice(colon + 1))
    else if (key === ':ID:') id = true
  }
  return kind === PROPERTIES_KIND && !id
}

/**
 * `parse` in pieces (EA15b part 4b, step 7b): the text cut at heading
 * starts (`scanHeadings`, the writer's cut), a piece closed at the first
 * heading `chars` or more past its own start, the text before the first
 * heading in the first piece. Each piece's lines are parsed alone and its
 * blocks appended, with a `yield` after each, so a caller can end its task
 * between them. The parser reads a heading from its own lines alone; the
 * Properties outlines are folded once, at the end, since an outline may
 * straddle two pieces (docs/plans/fields-as-rows.md). So the blocks are
 * `parse`'s.
 */
export function* parseInChunks(content: string, zone: string, chars = 1 << 20): Generator<void, OrgBlock[], void> {
  const starts = scanHeadings(content).starts
  const blocks: OrgBlock[] = []
  let from = 0
  for (const at of starts) {
    if (at - from < chars) continue
    for (const b of parseLines(content.slice(from, at), zone)) blocks.push(b)
    from = at
    yield
  }
  for (const b of parseLines(content.slice(from), zone)) blocks.push(b)
  yield
  return foldPropertiesOutlines(blocks)
}
