// Unlinked mentions: the rows whose text names a node with no link to it
// yet, the rule a page's list asks of the index, and its windows
// (docs/plans/split-placements.md, seam 8).

import { blankLinkSpans, holdsInOrder, searchWords, type UnlinkedMentions, type ListWindow, type ReferenceEntry } from '@aleph/shared'
import { Buffer } from 'node:buffer'
import type { Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { requireRow, pluckGet, rawAll } from './sql-rows.js'
import { referenceEntries, entryRows, LISTED_MENTION_SQL, placesWindows, type WindowAsked } from './references.js'
import { searchText } from '../db/search-words.js'
import { ftsQuote } from './search-match.js'
import { notCode } from './code-blocks.js'
import { isTagBlock } from './tag-routing.js'
import { isPropertyDefinition } from './properties-anchor.js'
import { nodeNames } from './node-names.js'

/**
 * Whether one of `ids` is an unlinked mention of `blockId` now, or is the
 * page itself, whose names are what the list looks for: a pause reads the
 * list again only then, or when one of them is listed, which the window
 * knows (EA9, docs/plans/ea9-semantic-index-by-change.md, §4). Today's
 * names and texts, as `getUnlinkedMentions` reads them.
 */
export function mentionsUnlinked(ctx: Ctx, blockId: string, ids: readonly string[]): boolean {
  if (ids.length === 0) return false
  if (ids.includes(blockId)) return true
  return (unlinkedAmong(ctx, blockId)?.(ids).size ?? 0) > 0
}

/**
 * Unlinked mentions' rule for `blockId`'s page, to ask of rows: of `ids`,
 * the ones the list holds, their text naming the page as the list's query
 * asks of the index, with no link to it. Rows in the Trash are the
 * caller's to leave out. Null when the page lists none: a tag's, a
 * field's, or one with no name of 4 bytes. Related asks it of the rows it
 * would list, since the page shows those already
 * (`docs/plans/related-blocks.md`, RB1b).
 */
export function unlinkedAmong(ctx: Ctx, blockId: string): ((ids: readonly string[]) => Set<string>) | null {
  if (isTagBlock(ctx, blockId) || isPropertyDefinition(ctx.db, blockId)) return null
  const match = mentionMatch(ctx, blockId)
  if (match === null) return null
  const linkedMarker = `[[id:${blockId}]`
  return (ids) => {
    const found = new Set<string>()
    if (ids.length === 0) return found
    const rows = statement(
      ctx.db,
      `SELECT b.id, b.content FROM blocks b WHERE b.id IN (SELECT value FROM json_each(?)) AND b.id != ? AND ${notCode('b')}
         AND b.id NOT IN (SELECT id FROM property_definitions)`,
      { raw: true },
    ).all(JSON.stringify(ids), blockId) as Array<[string, string]>
    // The rule the list's query asks of the index, asked of each row's text.
    for (const [id, content] of rows) {
      if (content.includes(linkedMarker)) continue
      if (namesOutsideLinks(content, match.names)) found.add(id)
    }
    return found
  }
}

export function getUnlinkedMentions(ctx: Ctx, blockId: string, limit: number, offset: number): UnlinkedMentions {
  const places = unlinkedPlaces(ctx, blockId)
  const from = Math.max(0, Math.min(Math.floor(offset), places.length))
  return { entries: referenceEntries(ctx, entryRows(ctx, places.slice(from, from + Math.max(0, Math.floor(limit))))), total: places.length }
}

/**
 * "Unlinked mentions": the places of the blocks whose text names the block
 * as a whole word, with no link to it yet, newest edit first. Light (EA10):
 * a page builds its own rows (`entryRows`). A page whose names the index
 * matches in more than 500 rows keeps its list as the writes come
 * (`unlinked-kept.ts`, EA15b part 10), read from there once kept.
 */
function unlinkedPlaces(ctx: Ctx, blockId: string): readonly string[] {
  // A tag's or a field's name is schema, so its page lists no unlinked
  // mentions (TASKS.md, 2026-09-30): the #task page listed every row that
  // says "task", and a field's page every row that says "status". A tag
  // page has "Tagged with this" for what carries it, and a field's page
  // "Used by tags" for the tags that bind it.
  if (isTagBlock(ctx, blockId) || isPropertyDefinition(ctx.db, blockId)) return []
  requireRow(pluckGet<string>(ctx.db, 'SELECT content FROM blocks WHERE id = ?', blockId))
  const kept = ctx.unlinked?.placesOf(blockId) ?? null
  if (kept !== null) return kept
  const rule = mentionMatch(ctx, blockId)
  return rule === null ? [] : readUnlinked(ctx, blockId, rule).map((e) => e.place)
}

/**
 * What a page's Unlinked mentions look for: its names' words, and the
 * full-text query for any of them in a row's text, whole and in order.
 */
export interface UnlinkedRule {
  readonly names: string[][]
  readonly query: string
}

/** A page's unlinked mention, light: its place, its block, and the block's last edit. */
export interface UnlinkedEntry {
  readonly place: string
  readonly block: string
  readonly at: number
}

/**
 * Unlinked mentions' order: the newest edit first, then the newer node (an id
 * is a UUIDv7, which holds its making's time), as the phone orders them
 * (backlog #1820); a node's own places by their ids.
 */
export function compareUnlinked(a: UnlinkedEntry, b: UnlinkedEntry): number {
  return b.at - a.at || (a.block > b.block ? -1 : a.block < b.block ? 1 : 0) || (a.place < b.place ? -1 : a.place > b.place ? 1 : 0)
}

/**
 * `blockId`'s rule for its Unlinked mentions; null when its page lists
 * none: a tag's, a field's, or one with no name of 4 bytes.
 */
export function unlinkedRule(ctx: Ctx, blockId: string): UnlinkedRule | null {
  if (isTagBlock(ctx, blockId) || isPropertyDefinition(ctx.db, blockId)) return null
  return mentionMatch(ctx, blockId)
}

// What a row the index matched must also be to be listed. A field's name is
// schema, never a mention of a node: a definition named "pessoas" came in
// once per place it has (under Properties, and its binding in each tag's
// Fields) as an unlinked mention of "Pessoas".
const UNLINKED_LISTED_SQL = `b.id != ?
         AND b.id NOT IN (SELECT block_id FROM trash)
         AND b.id NOT IN (SELECT id FROM property_definitions)
         AND ${notCode('b')}
         AND ${LISTED_MENTION_SQL}`

/**
 * `blockId`'s unlinked mentions by `rule`, light, in the list's order:
 * every one, or those of the blocks `among` names alone, the index asked of
 * each by its row (1.4 ms for 60 blocks at 500k, where the index's whole
 * list of matches costs 23; EA15b part 10).
 */
export function readUnlinked(ctx: Ctx, blockId: string, rule: UnlinkedRule, among?: readonly string[]): UnlinkedEntry[] {
  // The rows whose text holds one of the names, its words whole and in
  // order, by the one full-text index (S5): a link there reads as its label.
  const rows = (
    among === undefined
      ? rawAll(
          ctx.db,
          `SELECT p.id, b.id, b.updated_at, b.content
             FROM blocks b
             JOIN placements p ON p.block_id = b.id
             WHERE b.rowid IN (SELECT rowid FROM search_words WHERE search_words MATCH ?)
             AND ${UNLINKED_LISTED_SQL}
             ORDER BY b.updated_at DESC, b.id DESC, p.id`,
          rule.query,
          blockId,
        )
      : among.length === 0
        ? []
        : rawAll(
            ctx.db,
            `SELECT p.id, b.id, b.updated_at, b.content
               FROM json_each(?) j
               JOIN blocks b ON b.id = j.value
               JOIN placements p ON p.block_id = b.id
               WHERE EXISTS (SELECT 1 FROM search_words WHERE search_words MATCH ? AND rowid = b.rowid)
               AND ${UNLINKED_LISTED_SQL}
               ORDER BY b.updated_at DESC, b.id DESC, p.id`,
            JSON.stringify([...new Set(among)]),
            rule.query,
            blockId,
          )
  ) as Array<[string, string, number, string]>
  // Those with no formal link to the block yet, and a name outside every
  // link and address: inside one, "Link this" has nowhere to put the link.
  // A row with no link or address passes as the index matched it
  // (`MAY_HOLD_SPANS`).
  const linkedMarker = `[[id:${blockId}]`
  const out: UnlinkedEntry[] = []
  for (const [place, block, at, content] of rows) if (unlinkedText(content, linkedMarker, rule.names)) out.push({ place, block, at })
  return out
}

/**
 * Whether `content` may hold a span `linkSpans` reads: a link or an
 * address. A text with none says, word for word, what the full-text index
 * holds for it, since the index holds each row's words as the search rule
 * cuts them: a row the index matched names the block outside every link.
 * At 500k blocks 270 of the 33,264 rows a one-word name matched held one;
 * testing every row cost 530 ms, testing those 12 (EA15b part 10, E88).
 */
const MAY_HOLD_SPANS = /\[\[|https?:\/\/|www\./i

/**
 * Of a row the index matched for `names`, whether it is an unlinked
 * mention: no link to the block, and a name outside every link and address.
 */
function unlinkedText(content: string, linkedMarker: string, names: readonly string[][]): boolean {
  if (!MAY_HOLD_SPANS.test(content)) return true
  return !content.includes(linkedMarker) && namesOutsideLinks(content, names)
}

/**
 * Whether `content` says one of `names` (as words, whole and in order) at a
 * place a link can go: outside every link and address (`linkSpans`), the
 * spans `linkUnlinkedMention` skips too. A text with none reads as it is.
 */
function namesOutsideLinks(content: string, names: readonly string[][]): boolean {
  const words = searchText(blankLinkSpans(content), null).split(' ')
  return names.some((name) => holdsInOrder(words, name))
}

/**
 * The names an unlinked mention looks for (docs/plans/other-names.md): the
 * block's text as a label reads it and its other names, each of 4 bytes or
 * more, measured in UTF-8 bytes, so a two-character CJK title clears the bar;
 * as their words, and the full-text query for any of them in a row's text,
 * whole and in order. Null when the block has none.
 */
function mentionMatch(ctx: Ctx, blockId: string): UnlinkedRule | null {
  const names = nodeNames(ctx.db, blockId)
    .filter((n) => Buffer.byteLength(n, 'utf8') >= 4)
    .map(searchWords)
    .filter((words) => words.length > 0)
  if (names.length === 0) return null
  return { names, query: `{text} : (${names.map((words) => ftsQuote(words.join(' '))).join(' OR ')})` }
}

/** "Unlinked mentions", by window. */
export function readUnlinkedWindows(ctx: Ctx, blockId: string, windows: readonly WindowAsked[]): Array<ListWindow<ReferenceEntry>> {
  return placesWindows(ctx, unlinkedPlaces(ctx, blockId), windows)
}
