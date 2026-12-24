// A built row's line in the index (docs/plans/built-text.md, D6 to D8):
// which rows a tag with a text formula builds, the tag that builds each, and
// each row's typed text, read from the files' keys by one rule at a load and
// at a reload, so the two agree.
//
// A row a tag builds carries that tag itself (`block_tags`, `implied` 0), is
// no Calendar year, month or day and no anchor, has no kind of its own, and
// is neither a tag nor a definition (D8). A tag that extends one with a
// formula doesn't build with it: a row's tags are its own.

import type { Database } from 'better-sqlite3'
import { headingHash, type BuiltRowKeys, type OrgBlock } from '@aleph/org'
import { TAGS_BLOCK_ID } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { restTriggers } from '../db/triggers.js'

/** A row's keys as its file holds them (D5): `:TEXT:`, `:BUILT:`, `:TEXT_BY:`. */
export interface BuiltKeys {
  typed: string | null
  hash: string | null
  by: string | null
}

/** A heading's keys, or null when it holds none. */
function builtKeysOf(block: Pick<OrgBlock, 'typedText' | 'builtHash' | 'textBy'>): BuiltKeys | null {
  if (block.typedText === null && block.builtHash === null && block.textBy === null) return null
  return { typed: block.typedText, hash: block.builtHash, by: block.textBy }
}

/** Notes a heading's keys in `into`, when it holds any: the load's tree pass, for `settleBuiltRows`. */
export function noteBuiltKeys(into: Map<string, BuiltKeys>, id: string, block: Pick<OrgBlock, 'typedText' | 'builtHash' | 'textBy'>): void {
  const keys = builtKeysOf(block)
  if (keys !== null) into.set(id, keys)
}

/**
 * A tag as the files last held it, for the tags a reload read anew: its
 * name, and whether its heading said `:TEXT_BY: formula`. Undefined for a
 * tag the files held no heading of.
 */
export type TagAsWritten = (tagId: string) => { name: string; formula: boolean } | undefined

interface Line {
  tag_id: string | null
  typed: string
  stopped: number
}

export interface FormulaTag {
  id: string
  name: string
}

/** Each live tag with a text formula, by id and name. */
const FORMULA_TAGS = 'SELECT f.tag_id AS id, l.tag AS name FROM tag_text_formulas f JOIN tag_lineage l ON l.tag_id = f.tag_id AND l.ancestor_id = f.tag_id'

/** The rows such a tag builds (D8), with the tag; `@among` narrows them. */
const carriersSql = (narrow: string) =>
  `SELECT bt.block_id AS block, t.id AS id, t.name AS name FROM (${FORMULA_TAGS}) t ` +
  'JOIN block_tags bt ON bt.tag = t.name AND bt.implied = 0 ' +
  'JOIN blocks b ON b.id = bt.block_id ' +
  "WHERE b.kind IS NULL AND b.id NOT LIKE '00000000-0000-0000-%' " +
  'AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.block_id = b.id AND p.parent_id = @tags) ' +
  `AND NOT EXISTS (SELECT 1 FROM property_definitions d WHERE d.id = b.id)${narrow}`

const AMONG = ' AND bt.block_id IN (SELECT value FROM json_each(@among))'

/** Each row's tags with a formula, in name order, then id: the first builds a row no `:TEXT_BY:` names a tag on (D8). */
function carriersOf(db: Database, among: readonly string[] | null): Map<string, FormulaTag[]> {
  const rows = (
    among === null
      ? statement(db, carriersSql('')).all({ tags: TAGS_BLOCK_ID })
      : statement(db, carriersSql(AMONG)).all({ tags: TAGS_BLOCK_ID, among: JSON.stringify(among) })
  ) as Array<{ block: string; id: string; name: string }>
  const by = new Map<string, FormulaTag[]>()
  for (const r of rows) {
    const list = by.get(r.block)
    if (list === undefined) by.set(r.block, [{ id: r.id, name: r.name }])
    else list.push({ id: r.id, name: r.name })
  }
  for (const list of by.values()) list.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
  return by
}

/**
 * The keys the writer last wrote for a row whose file a reload didn't read,
 * from its line (`serialize.ts`, `builtLines`): its typed text where it
 * differs from the heading, the heading's hash beside it while the row is
 * built, and `:TEXT_BY:` once building stopped, or naming the building tag
 * while the row carried two tags with formulas.
 */
function keysOfLine(line: Line, heading: string, formulaTags: number, tagName: string | undefined): BuiltKeys | null {
  const stopped = line.stopped === 1
  const typed = line.typed === heading ? null : line.typed
  const by = stopped ? 'typed' : formulaTags > 1 && tagName !== undefined ? `#${tagName}` : null
  const hash = stopped || typed === null ? null : headingHash(heading)
  return typed === null && by === null ? null : { typed, hash, by }
}

/**
 * The lines of the rows `pending` names and of the rows tags with formulas
 * build, from the files' keys (D6), with `blocks.content` holding each
 * row's heading as a load reads it:
 *
 * 1. `:TEXT_BY: typed`: building stopped, the heading is the row's text.
 * 2. No `:TEXT:`: the heading is the typed text.
 * 3. `:TEXT:` and a `:BUILT:` equal to the heading's hash: the heading is
 *    Aleph's, and `:TEXT:` the typed text.
 * 4. `:TEXT:` and another `:BUILT:`, or none: the heading was edited outside
 *    Aleph, so building stops; `:TEXT:` is kept.
 * 5. `:TEXT:` on a row no tag builds: the row's text is its typed text.
 *
 * A load passes no `touched`: the tables start empty, and every row is
 * read. A reload passes the headings it wrote or dropped (`touched`), whose
 * lines it dropped with their other rows, and `asWritten`, its tags as the
 * files held them before: the rows those tags build or built are settled
 * too, each from its line where the reload didn't read its file, as the
 * file the writer wrote from that line holds it.
 */
export function settleBuiltRows(db: Database, pending: ReadonlyMap<string, BuiltKeys>, touched?: readonly string[], asWritten?: TagAsWritten): void {
  const targets = touched === undefined ? null : reloadTargets(db, touched, pending)
  const carriers = carriersOf(db, targets)
  const rows = targets ?? [...new Set([...carriers.keys(), ...pending.keys()])]
  if (rows.length === 0) return
  const writtenCount = targets === null ? null : formulaTagsAsWritten(db, touched ?? [], asWritten)

  const lineOf = statement(db, 'SELECT tag_id, typed, stopped FROM built_rows WHERE block_id = ?')
  const contentOf = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
  const drop = statement(db, 'DELETE FROM built_rows WHERE block_id = ?')
  const insert = statement(db, 'INSERT INTO built_rows (block_id, tag_id, typed, stopped) VALUES (?, ?, ?, ?)')
  const retext = statement(db, 'UPDATE blocks SET content = ? WHERE id = ? AND content IS NOT ?')

  for (const id of rows) {
    const line = lineOf.get(id) as Line | undefined
    const heading = contentOf.get(id) as string | undefined
    if (line !== undefined) drop.run(id)
    if (heading === undefined) continue
    const fromLine = () =>
      line === undefined || writtenCount === null ? null : keysOfLine(line, heading, writtenCount.count(id), writtenCount.name(line.tag_id))
    const settled = settleRow(pending.get(id) ?? fromLine(), heading, carriers.get(id) ?? [])
    if ('text' in settled) retext.run(settled.text, id, settled.text)
    else if ('tag' in settled) insert.run(id, settled.tag, settled.typed, settled.stopped ? 1 : 0)
  }
}

/** One row's place in D6's rule: its line, the text it reads as (5), or nothing. */
type Settled = { tag: string; typed: string; stopped: boolean } | { text: string } | Record<string, never>

function settleRow(keys: BuiltKeys | null, heading: string, tags: readonly FormulaTag[]): Settled {
  const first = tags[0]
  // 5: no tag builds it, so its typed text is its text.
  if (first === undefined) return keys?.typed != null && keys.by !== 'typed' ? { text: keys.typed } : {}
  const named = keys?.by?.startsWith('#') === true ? keys.by.slice(1) : null
  const tag = (tags.find((t) => t.name === named) ?? first).id
  if (keys?.by === 'typed') return { tag, typed: keys.typed ?? heading, stopped: true }
  if (keys?.typed == null) return { tag, typed: heading, stopped: false }
  return { tag, typed: keys.typed, stopped: keys.hash !== headingHash(heading) }
}

/**
 * The rows a reload settles: the headings it touched, the rows whose lines
 * name a tag it touched, the rows a touched tag with a formula builds, and
 * those with keys in the text it read.
 */
function reloadTargets(db: Database, touched: readonly string[], pending: ReadonlyMap<string, BuiltKeys>): string[] {
  const among = JSON.stringify(touched)
  const lines = statement(db, 'SELECT block_id FROM built_rows WHERE tag_id IN (SELECT value FROM json_each(?))', { pluck: true }).all(among) as string[]
  const built = statement(
    db,
    'SELECT bt.block_id FROM tag_text_formulas f JOIN tag_lineage l ON l.tag_id = f.tag_id AND l.ancestor_id = f.tag_id ' +
      'JOIN block_tags bt ON bt.tag = l.tag AND bt.implied = 0 WHERE f.tag_id IN (SELECT value FROM json_each(?))',
    { pluck: true },
  ).all(among) as string[]
  return [...new Set([...touched, ...lines, ...built, ...pending.keys()])]
}

/**
 * How many tags with formulas each row carried when its file was written,
 * and each tag's name then: the tags a reload read anew as the files held
 * them (`asWritten`), the others as the index holds them.
 */
function formulaTagsAsWritten(
  db: Database,
  touched: readonly string[],
  asWritten: TagAsWritten | undefined,
): { count: (row: string) => number; name: (tag: string | null) => string | undefined } {
  const read = new Set(touched)
  const names = new Map<string, string>()
  for (const t of statement(db, FORMULA_TAGS).all() as FormulaTag[]) if (!read.has(t.id)) names.set(t.id, t.name)
  for (const id of read) {
    const was = asWritten?.(id)
    if (was?.formula === true) names.set(id, was.name)
  }
  const formulaNames = new Set(names.values())
  const tagsOf = statement(db, 'SELECT tag FROM block_tags WHERE block_id = ? AND implied = 0', { pluck: true })
  return {
    count: (row: string) => (tagsOf.all(row) as string[]).filter((name) => formulaNames.has(name)).length,
    name: (tag: string | null) => {
      if (tag === null) return undefined
      return (
        names.get(tag) ?? asWritten?.(tag)?.name ?? (statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(tag) as string | undefined)
      )
    },
  }
}

/** The scope a save's read of a few files takes (`../org-sync/serialize-data.ts`, `SCOPE`). */
const IN_SCOPE = ' AND r.block_id IN (SELECT id FROM temp.org_scope)'

/** Whether the line `r`'s row carries two tags with formulas or more: its file and its record name the building tag (D8). */
const TWO_FORMULA_TAGS =
  '(SELECT COUNT(*) FROM block_tags bt JOIN tag_lineage l ON l.tag = bt.tag AND l.tag_id = l.ancestor_id ' +
  'JOIN tag_text_formulas f ON f.tag_id = l.tag_id WHERE bt.block_id = r.block_id AND bt.implied = 0) > 1'

/** Each row's line as its file writes it (D5): the building tag named while the row carries two tags with formulas (D8). */
const keysSql = (scope: string) =>
  `SELECT r.block_id, r.typed, r.stopped, CASE WHEN ${TWO_FORMULA_TAGS} THEN (SELECT content FROM blocks WHERE id = r.tag_id) END AS by FROM built_rows r WHERE 1${scope}`

/** Each built row's keys, for a save: every row's, or the scope's (`scoped`). */
export function readBuiltRowKeys(db: Database, scoped: boolean): Map<string, BuiltRowKeys> {
  const rows = statement(db, keysSql(scoped ? IN_SCOPE : '')).all() as Array<{ block_id: string; typed: string; stopped: number; by: string | null }>
  return new Map(rows.map((r) => [r.block_id, { typed: r.typed, stopped: r.stopped === 1, by: r.by }]))
}

/** A built row's line as the devices' document records it (D10), as its file writes it: the building tag by its id. */
export interface BuiltLine {
  readonly typed: string
  readonly stopped: boolean
  /** The building tag's id, while the row carries two tags with formulas and building hasn't stopped. */
  readonly by: string | null
}

/**
 * One row's line, as `readBuiltRowKeys` reads every row's, as a column of the
 * statement that reads the block (`id` names its id there): the document
 * reads every block at a seed, and a second statement a block for the few
 * rows a tag builds was 9,847 more statements at an open of 9,847 blocks
 * (macedotavares/aleph-backlog#1868). `builtLineOfColumn` reads it.
 */
export const builtLineSql = (id: string): string =>
  `(SELECT json_array(r.typed, r.stopped, CASE WHEN ${TWO_FORMULA_TAGS} THEN r.tag_id END) FROM built_rows r WHERE r.block_id = ${id})`

/** A row's `builtLineSql` column; undefined for a row with none. */
export function builtLineOfColumn(column: unknown): BuiltLine | undefined {
  if (typeof column !== 'string') return undefined
  const [typed, stopped, by] = JSON.parse(column) as [string, number, string | null]
  return { typed, stopped: stopped === 1, by: stopped === 1 ? null : by }
}

/** Which of `among` a tag with a text formula builds now (D8). */
export function formulaCarriers(db: Database, among: readonly string[]): Set<string> {
  return among.length === 0 ? new Set() : new Set(carriersOf(db, among).keys())
}

/** A typed text as the line keeps it: without the spaces it begins or ends in, which a drawer line can't hold (D5). */
export function typedAsKept(text: string): string {
  return text.trim()
}

/** Whether a tag builds `row` now with building on: its text is the tag's to build, and what is typed is its typed text (D9). */
export function isBuilding(db: Database, row: string): boolean {
  return typedWhileBuilding(db, row) !== null
}

/** The typed text of a row a tag builds now; null for a row no tag builds or whose building stopped. */
export function typedWhileBuilding(db: Database, row: string): string | null {
  const typed = statement(db, 'SELECT typed FROM built_rows WHERE block_id = ? AND stopped = 0', { pluck: true }).get(row) as string | undefined
  return typed ?? null
}

/** The tags with a text formula that build `row` now, in name order (D8); none for a row no such tag builds. */
export function formulaTagsOn(db: Database, row: string): readonly FormulaTag[] {
  return carriersOf(db, [row]).get(row) ?? []
}

/**
 * The tags as the index holds them now, for a take (D10): a row the take
 * didn't write is settled from its line as it stands, naming its building tag
 * while it carries two tags with formulas now. A tag in the Trash has none.
 */
export function tagsAsIndexed(db: Database): TagAsWritten {
  const read = statement(
    db,
    'SELECT content AS name, EXISTS (SELECT 1 FROM tag_text_formulas WHERE tag_id = b.id) AND b.id NOT IN (SELECT block_id FROM trash) AS formula FROM blocks b WHERE b.id = ?',
  )
  return (tagId) => {
    const row = read.get(tagId) as { name: string; formula: number } | undefined
    return row === undefined ? undefined : { name: row.name, formula: row.formula === 1 }
  }
}

/**
 * A load's log of builds (D9, stage 3): its triggers (migration v60) rest
 * while the load writes, and once its rows are in, the log holds every tag
 * with a formula, so the session builds each row from what its file holds
 * (D6's cases 2 and 3: a `:TEXT:` or a property edited outside Aleph
 * reaches the heading). Returns what puts the triggers back.
 */
export function restBuildsOwedTriggers(db: Database): () => void {
  const back = restTriggers(db, 'builds_owed_*')
  return () => {
    statement(db, 'DELETE FROM builds_owed').run()
    statement(db, "INSERT INTO builds_owed (kind, id) SELECT 't', tag_id FROM tag_text_formulas").run()
    back()
  }
}
