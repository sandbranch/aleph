// The main process's check of its change sets (EA6,
// docs/plans/ea6-every-write-says-what-it-changed.md), on with
// `ALEPH_VERIFY_CHANGES=1`, which the e2e harness sets.
//
// Each drain's record is held against a diff of the watched tables since the
// drain before, mapped to what the triggers record by plain code, kept apart
// from them (`change-sets.ts`): a table the triggers leave out, a column they
// don't compare, a write they never see. A name the record lacks is printed
// and written to the index folder's `change-set-misses.log`, which fails the
// spec. A name it holds beyond the diff is no miss: a row written and put
// back between two drains.

import type { Database } from 'better-sqlite3'
import { appendFileSync } from 'node:fs'
import { TAGS_BLOCK_ID, present, nowDate } from '@aleph/shared'
import type { RawChanges, RawKind } from './change-sets.js'
import { statement } from './db/statements.js'
import { quoteIdent } from './db/sql.js'

/** Every table a window shows, by its key's columns. */
const TABLES: Record<string, readonly string[]> = {
  blocks: ['id'],
  placements: ['id'],
  trash: ['block_id'],
  block_tags: ['block_id', 'tag'],
  block_properties: ['id'],
  block_hidden_fields: ['block_id', 'property_id'],
  block_property_values: ['id'],
  block_views: ['block_id'],
  block_search_queries: ['block_id'],
  block_trails: ['block_id'],
  built_rows: ['block_id'],
  block_links: ['target', 'kind', 'source_kind', 'source_id'],
  property_definitions: ['id'],
  tag_properties: ['tag', 'property_id'],
  tag_extends: ['tag_id', 'parent_id'],
  tag_tasks: ['tag_id'],
  tag_text_formulas: ['tag_id'],
  tag_colors: ['tag_id'],
  tag_clippings: ['tag_id'],
  tag_children: ['tag_id'],
  tag_field_settings: ['property_id', 'tag'],
}

type Row = Record<string, unknown>
/** Each table's rows by key, as they stand. */
export type Tables = Map<string, Map<string, Row>>

/** A name a change set must hold, with the table whose row asked for it. */
type Expected = [kind: RawKind, id: string, table: string]

function readTables(db: Database): Tables {
  const tables: Tables = new Map()
  for (const [table, keys] of Object.entries(TABLES)) {
    const rows = new Map<string, Row>()
    for (const row of statement(db, `SELECT * FROM main.${quoteIdent(table)}`).all() as Row[]) {
      rows.set(JSON.stringify(keys.map(k => row[k])), row)
    }
    tables.set(table, rows)
  }
  return tables
}

const str = (v: unknown): string => String(v)

/** What a row names, as it was or as it is. */
function namesOf(table: string, r: Row): Array<[RawKind, string]> {
  switch (table) {
    case 'blocks':
      return [['block', str(r['id'])]]
    case 'placements': {
      const out: Array<[RawKind, string]> = [
        ['list', r['parent_id'] === null ? '' : str(r['parent_id'])],
        ['place', str(r['block_id'])],
      ]
      if (r['parent_id'] === TAGS_BLOCK_ID) out.push(['tagBlock', str(r['block_id'])])
      return out
    }
    case 'trash':
      return [['trash', str(r['block_id'])]]
    case 'block_tags':
      return [
        ['tags', str(r['block_id'])],
        ['tagName', str(r['tag'])],
      ]
    case 'block_properties':
    case 'block_hidden_fields':
      return [['fields', str(r['block_id'])]]
    case 'block_property_values':
      return r['ref_block_id'] === null
        ? [['value', str(r['property_id'])]]
        : [
            ['value', str(r['property_id'])],
            ['valueRef', str(r['ref_block_id'])],
          ]
    case 'block_views':
      return [['list', str(r['block_id'])]]
    case 'built_rows':
      return [['block', str(r['block_id'])]]
    case 'block_search_queries':
    case 'block_trails':
      return [['query', str(r['block_id'])]]
    case 'block_links': {
      const out: Array<[RawKind, string]> = [['refs', str(r['target'])]]
      if (r['sole'] === 1 && r['source_kind'] === 'block' && (r['kind'] === 'id' || r['kind'] === 'ref')) {
        out.push(['places', str(r['target'])])
      }
      if (r['kind'] === 'file' && r['source_kind'] === 'block') out.push(['refs', str(r['source_id'])])
      return out
    }
    case 'property_definitions':
      return [['definition', str(r['id'])]]
    case 'tag_properties':
      return [
        ['tagSchema', str(r['tag'])],
        ['refs', str(r['property_id'])],
      ]
    case 'tag_extends':
      return [
        ['tagBlock', str(r['tag_id'])],
        ['tagBlock', str(r['parent_id'])],
      ]
    case 'tag_tasks':
      return [['tagBlock', str(r['tag_id'])]]
    case 'tag_text_formulas':
      return [
        ['tagBlock', str(r['tag_id'])],
        ['global', 'tag-settings'],
      ]
    case 'tag_colors':
    case 'tag_clippings':
    case 'tag_children':
      return [['global', 'tag-settings']]
    case 'tag_field_settings':
      return [['definition', str(r['property_id'])]]
    default:
      throw new Error(`No names for ${table}`)
  }
}

/** The blocks with a place directly under Tags. */
function tagBlocks(tables: Tables): Set<string> {
  const out = new Set<string>()
  for (const p of present(tables.get('placements')).values()) if (p['parent_id'] === TAGS_BLOCK_ID) out.add(str(p['block_id']))
  return out
}

/** How many places each block has. */
function placeCounts(tables: Tables): Map<string, number> {
  const out = new Map<string, number>()
  for (const p of present(tables.get('placements')).values()) out.set(str(p['block_id']), (out.get(str(p['block_id'])) ?? 0) + 1)
  return out
}

/** The blocks with a place under Tags, before and after, read once a rename asks. */
interface TagBlocksAt {
  before: Tables
  after: Tables
  was?: Set<string>
  is?: Set<string>
}

/**
 * What a blocks row that changed names: its edited time alone in `edited`,
 * and its row nowhere else (#1910); else the row, old and new, its kind, and
 * a tag block's names before and after a rename under Tags.
 */
function blockNames(old: Row, now: Row, tags: TagBlocksAt): Array<[RawKind, string]> {
  const id = str(now['id'])
  if (old['updated_at'] !== now['updated_at'] && JSON.stringify({ ...old, updated_at: null }) === JSON.stringify({ ...now, updated_at: null })) {
    return [['edited', id]]
  }
  const out = [...namesOf('blocks', old), ...namesOf('blocks', now)]
  if (old['kind'] !== now['kind'] || old['clip_document'] !== now['clip_document']) out.push(['kind', id])
  if (old['content'] !== now['content']) {
    tags.was ??= tagBlocks(tags.before)
    tags.is ??= tagBlocks(tags.after)
    if (tags.was.has(id) && tags.is.has(id)) out.push(['tagSchema', str(old['content'])], ['tagSchema', str(now['content'])])
  }
  return out
}

/** What a change set must name for the rows that changed between two readings. */
function expectedNames(before: Tables, after: Tables): Expected[] {
  const out: Expected[] = []
  const push = (table: string, names: Array<[RawKind, string]>) => {
    for (const [kind, id] of names) out.push([kind, id, table])
  }
  const tags: TagBlocksAt = { before, after }
  for (const table of Object.keys(TABLES)) {
    const was = present(before.get(table))
    const is = present(after.get(table))
    for (const [key, old] of was) {
      const now = is.get(key)
      if (now === undefined) {
        push(table, namesOf(table, old))
        continue
      }
      if (JSON.stringify(old) === JSON.stringify(now)) continue
      if (table === 'blocks') {
        push(table, blockNames(old, now, tags))
        continue
      }
      push(table, namesOf(table, old))
      push(table, namesOf(table, now))
    }
    for (const [key, now] of is) if (!was.has(key)) push(table, namesOf(table, now))
  }
  const placesBefore = placeCounts(before)
  const placesAfter = placeCounts(after)
  for (const id of new Set([...placesBefore.keys(), ...placesAfter.keys()])) {
    if ((placesBefore.get(id) ?? 0) > 0 !== (placesAfter.get(id) ?? 0) > 0) push('placements', [['placed', id]])
  }
  return out
}

/** The names `expected` holds that `recorded` lacks. */
function missedNames(expected: readonly Expected[], recorded: RawChanges): Expected[] {
  const seen = new Set<string>()
  const out: Expected[] = []
  for (const name of expected) {
    const [kind, id] = name
    if (recorded.get(kind)?.has(id) === true) continue
    const key = `${kind}\u0000${id}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push(name)
  }
  return out
}

/** The session's check: the tables as the last drain left them, and where a miss is written. */
export class ChangeSetCheck {
  private before: Tables

  constructor(
    private readonly db: Database,
    private readonly log: string,
  ) {
    this.before = readTables(db)
  }

  /**
   * The tables as they stand become what the next drain is held against,
   * with nothing held now: every window reads everything again (a large
   * write rolled back, EA15d part 4), so no change set names what changed.
   */
  rebase(): void {
    this.before = readTables(this.db)
  }

  /** Hold one drain's record against what the tables say changed since the last. */
  compare(recorded: RawChanges): void {
    const after = readTables(this.db)
    const missed = missedNames(expectedNames(this.before, after), recorded)
    this.before = after
    if (missed.length === 0) return
    const report =
      `${nowDate().toISOString()} a change set missed ${missed.length} names:\n` +
      missed.map(([kind, id, table]) => `  ${kind} ${id} (a ${table} row)\n`).join('')
    console.error(`[changes] ${report}`)
    try {
      appendFileSync(this.log, report)
    } catch {
      // why: the console has it.
    }
  }
}
