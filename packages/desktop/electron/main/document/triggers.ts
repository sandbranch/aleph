// What each write changed in what the document keeps (EA13,
// docs/plans/ea13-devices-in-sync.md, §3): temporary triggers of the
// document's own, beside the writer's (`org-sync/org-writer.ts`) and the
// change sets' (`change-sets.ts`), recording into `temp.document_change`
// the ids the translator reads again.
//
// The change sets name what the windows show: a word typed into a node that
// 585 rows hold as a value named all 585 holders (EA7). These name what the
// document keeps, by id: a value's row, never its holder for the text the
// index keeps beside it; a field's row when it changes beyond the key a
// definition's rename moves. A tag's rename (`db/relabel.ts`) is recorded by
// none: the document keeps a tag by its id. The translator reads each
// record named again, and loads its bucket only where it reads differently
// from what the document holds (`store.ts`, the projections).
//
// The kinds:
//   block    a block's record: its row, tags, fields, hidden fields, places
//   edited   a block whose edited time moved: the translator sets its record's
//            time alone when nothing else named the block (#1931)
//   calendar a block placed in the calendar or taken out: its subtree's records
//   value    a field row whose values changed: the translator names its holder
//   list     a parent's child list, '' for the roots
//   tagName  a tag's bindings, by the tag's name
//   tagIdentity a tag's name that may name another tag block now: its carriers and bindings
//   s:<table> a settings table's rows, by the block they belong to
//
// Beside them, the list feed (`index-lists.ts`, #1978) records each block
// whose place in a long list the translator keeps a copy of changed, in a
// table of its own that the drains leave alone.

import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, TAGS_BLOCK_ID } from '@aleph/shared'
import { ensureRelabelMark, NOT_RELABELLING } from '../db/relabel.js'
import { statement } from '../db/statements.js'
import { installListFeed, uninstallListFeed } from './index-lists.js'

const TABLE = 'temp.document_change'
const EVENTS = ['insert', 'update', 'delete'] as const
type Event = (typeof EVENTS)[number]
type Row = 'old' | 'new'

interface Name {
  kind: string
  id: string
  /** When it applies, beside the watch's own condition. */
  when?: string
}

interface Watch {
  table: string
  /** What each row names, the old and the new alike. */
  names: (r: Row) => Name[]
  /** An update's condition; every column but the row's own times when left out. */
  when?: string
  /** A row's condition, at every event. */
  only?: (r: Row) => string
  /**
   * A column whose change alone is named apart, in `kind`, by `id`: an update
   * names what every row names only when `when` holds, the column left out of
   * it, and names `kind` only when `when` doesn't hold (#1931).
   */
  apart?: { column: string; kind: string; id: string }
}

const changed = (...cols: string[]) => cols.map((c) => `old."${c}" IS NOT new."${c}"`).join(' OR ')

/** A block's text: a tag block's name. */
const TAG_NAME = (id: string) => `(SELECT content FROM main.blocks WHERE id = ${id})`

/** Whether `parent` is the Calendar, a year or a month of it. */
const IN_CALENDAR = (parent: string) =>
  `(${parent} = '${DAYS_BLOCK_ID}' OR ${parent} IN (SELECT block_id FROM main.placements WHERE parent_id = '${DAYS_BLOCK_ID}') ` +
  `OR ${parent} IN (SELECT p.block_id FROM main.placements p JOIN main.placements q ON q.block_id = p.parent_id WHERE q.parent_id = '${DAYS_BLOCK_ID}'))`

/** Each table the document reads, and what its rows name. */
const WATCHED: readonly Watch[] = [
  {
    table: 'blocks',
    names: (r) => [{ kind: 'block', id: `${r}.id` }],
    // `type` is the index's own, read from the text; a template copy's tag
    // the document keeps by its id.
    when: `${changed('id', 'content', 'kind', 'note', 'task_state', 'closed_at', 'planning', 'code_header', 'aliases', 'template_source_id', 'last_repeat', 'clip_place', 'clip_document', 'origin', 'changed_by', 'made_at', 'geo', 'radius', 'place_quiet', 'role', 'icon', 'cover', 'created_at')} OR (old.template_tag IS NOT new.template_tag AND ${NOT_RELABELLING})`,
    // A write of the edited time alone, as a field's value written makes on its holder, names the block in `edited` alone.
    // An edit that changes another column too names it in `block` alone: each change is named once, by the narrowest
    // kind, since these rows size the translator's slices and the wait in `whenCaughtUp`. `change-sets.ts` names
    // `edited` whenever the time moves, for the windows, which read both: the document departs from it on purpose (#1931).
    apart: { column: 'updated_at', kind: 'edited', id: 'new.id' },
  },
  // A tag a Calendar level gives is no part of its node's record: each device makes it from the setting (`services/calendar-tags.ts`).
  {
    table: 'block_tags',
    names: (r) => [{ kind: 'block', id: `${r}.block_id` }],
    when: `(${changed('block_id', 'tag', 'implied')}) AND ${NOT_RELABELLING}`,
    only: (r) => `${r}.implied = 0`,
  },
  {
    table: 'block_properties',
    names: (r) => [{ kind: 'block', id: `${r}.block_id` }],
    // A definition's rename moves its holders' keys, which the document keeps by its id.
    when: `${changed('block_id', 'property_id', 'source', 'value', 'created_at')} OR (new.property_id IS NULL AND old.key IS NOT new.key)`,
  },
  { table: 'block_hidden_fields', names: (r) => [{ kind: 'block', id: `${r}.block_id` }], when: changed('block_id', 'property_id', 'created_at') },
  { table: 'block_template_declines', names: (r) => [{ kind: 'block', id: `${r}.block_id` }], when: changed('block_id', 'source_id', 'created_at') },
  {
    table: 'block_property_values',
    names: (r) => [
      { kind: 'value', id: `${r}.property_id` },
      // Its block's line may be the value's own, or stop being it.
      { kind: 'block', id: `${r}.ref_block_id` },
    ],
    when: changed('property_id', 'ref_block_id', 'position', 'value'),
  },
  {
    table: 'placements',
    names: (r) => [
      { kind: 'list', id: `ifnull(${r}.parent_id, '')` },
      { kind: 'block', id: `${r}.block_id` },
      // A block placed in the calendar, or taken out of it: what is under it
      // is the calendar's, written while it holds a row, or not.
      { kind: 'calendar', id: `${r}.block_id`, when: IN_CALENDAR(`${r}.parent_id`) },
      // A tag block placed in Tags or taken out: its name may name another block now.
      { kind: 'tagIdentity', id: TAG_NAME(`${r}.block_id`), when: `${r}.parent_id = '${TAGS_BLOCK_ID}'` },
    ],
    when: changed('block_id', 'parent_id', 'position', 'is_reference'),
  },
  // A link to a block, from a row, a value or a query: a value's line stops
  // or starts being the value's own, a day is written or left out. The
  // translator reads it again, and loads its bucket only where it reads
  // differently.
  { table: 'block_links', names: (r) => [{ kind: 'block', id: `${r}.target` }] },
  { table: 'property_definitions', names: (r) => [{ kind: 's:property_definitions', id: `${r}.id` }] },
  {
    table: 'tag_properties',
    names: (r) => [{ kind: 'tagName', id: `${r}.tag` }],
    when: `(${changed('tag', 'property_id', 'position', 'required')}) AND ${NOT_RELABELLING}`,
  },
  { table: 'tag_colors', names: (r) => [{ kind: 's:tag_colors', id: `${r}.tag_id` }] },
  { table: 'tag_extends', names: (r) => [{ kind: 's:tag_extends', id: `${r}.tag_id` }] },
  { table: 'tag_tasks', names: (r) => [{ kind: 's:tag_tasks', id: `${r}.tag_id` }] },
  // A tag's text formula: its row, and its carriers, whose records name the building tag while they carry two such tags.
  {
    table: 'tag_text_formulas',
    names: (r) => [
      { kind: 's:tag_text_formulas', id: `${r}.tag_id` },
      { kind: 'tagIdentity', id: TAG_NAME(`${r}.tag_id`) },
    ],
  },
  // A built row's line: its record's text is its typed text (docs/plans/built-text.md, D10). The editor's parts and a
  // build's error are the index's own.
  { table: 'built_rows', names: (r) => [{ kind: 'block', id: `${r}.block_id` }], when: changed('block_id', 'tag_id', 'typed', 'stopped') },
  { table: 'tag_clippings', names: (r) => [{ kind: 's:tag_clippings', id: `${r}.tag_id` }] },
  { table: 'tag_children', names: (r) => [{ kind: 's:tag_children', id: `${r}.tag_id` }] },
  { table: 'tag_field_settings', names: (r) => [{ kind: 's:tag_field_settings', id: `${r}.property_id` }] },
  { table: 'block_search_queries', names: (r) => [{ kind: 's:block_search_queries', id: `${r}.block_id` }] },
  {
    table: 'block_trails',
    names: (r) => [
      { kind: 's:block_trails', id: `${r}.block_id` },
      // Its ends are links too.
      { kind: 'block', id: `${r}.from_id` },
      { kind: 'block', id: `${r}.to_id` },
    ],
  },
  { table: 'block_views', names: (r) => [{ kind: 's:block_views', id: `${r}.block_id` }] },
  {
    table: 'trash',
    names: (r) => [
      { kind: 's:trash', id: `${r}.block_id` },
      // A tag block in or out of the trash: its name may name another block now.
      {
        kind: 'tagIdentity',
        id: TAG_NAME(`${r}.block_id`),
        when: `EXISTS (SELECT 1 FROM main.placements WHERE block_id = ${r}.block_id AND parent_id = '${TAGS_BLOCK_ID}')`,
      },
    ],
  },
  { table: 'org_preamble', names: () => [{ kind: 's:org_preamble', id: "''" }] },
  { table: 'graph_node_positions', names: (r) => [{ kind: 's:graph_node_positions', id: `${r}.node_id` }] },
  { table: 'asset_widths', names: (r) => [{ kind: 's:asset_widths', id: `${r}.block_id` }] },
  { table: 'cover_positions', names: (r) => [{ kind: 's:cover_positions', id: `${r}.block_id` }] },
  { table: 'workspace_settings', names: (r) => [{ kind: 's:workspace_settings', id: `${r}.key` }] },
]

/** Every column of `table` but its own times. */
function whenChanged(db: Database, table: string): string {
  const cols = (db.prepare(`SELECT name FROM pragma_table_info(?, 'main')`).pluck().all(table) as string[]).filter(
    (c) => c !== 'created_at' && c !== 'updated_at',
  )
  return changed(...cols)
}

/**
 * One insert per name. No conflict clause: an upsert's own ON CONFLICT
 * overrides the trigger's (as in `change-sets.ts`), so it checks for the row.
 */
function record({ kind, id, when }: Name, only?: string): string {
  const conditions = [only, when]
    .filter((c): c is string => c !== undefined)
    .map((c) => ` AND (${c})`)
    .join('')
  return (
    `INSERT INTO ${TABLE} (kind, id) SELECT '${kind}', ${id} WHERE ${id} IS NOT NULL${conditions} ` +
    `AND NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE kind = '${kind}' AND id = ${id});`
  )
}

/** `name` held to `cond` besides its own condition: with a column apart, what every row names holds to another column changing. */
const heldTo = (name: Name, cond: string): Name => ({ ...name, when: name.when === undefined ? cond : `(${name.when}) AND (${cond})` })

/** A watch's trigger on one event: its condition, and the names its body records. */
function triggerOf(db: Database, watch: Watch, event: Event): { when: string; body: string } {
  const rows: Row[] = event === 'insert' ? ['new'] : event === 'delete' ? ['old'] : ['old', 'new']
  const update = event === 'update'
  const own = update ? (watch.when ?? whenChanged(db, watch.table)) : ''
  const apart = update ? watch.apart : undefined
  const names = rows.flatMap((r) => watch.names(r).map((name) => record(apart === undefined ? name : heldTo(name, own), watch.only?.(r))))
  if (apart === undefined) return { when: update ? `WHEN ${own}` : '', body: names.join(' ') }
  const moved = changed(apart.column)
  // Named apart only when nothing else changed: a block read whole writes its time with the rest.
  names.push(record({ kind: apart.kind, id: apart.id, when: `(${moved}) AND NOT (${own})` }))
  return { when: `WHEN (${own}) OR ${moved}`, body: names.join(' ') }
}

const triggerName = (table: string, event: Event) => `document_${table}_${event}`

/** The ids recorded since the last drain, by kind. */
export type DocumentChanges = Map<string, Set<string>>

/** `more` joined to `into`, kind by kind. */
export function joinChanges(into: DocumentChanges, more: DocumentChanges): void {
  for (const [kind, ids] of more) {
    let had = into.get(kind)
    if (had === undefined) into.set(kind, (had = new Set()))
    for (const id of ids) had.add(id)
  }
}

/**
 * What a rebuild built the index without, of what the index before it held,
 * with the lists it stood in: the record goes with the index (#2016, #2031).
 */
export interface Dropped {
  blocks: readonly string[]
  lists: readonly string[]
}

/**
 * `dropped` named on `db`'s connection as a write names what it changes, for
 * the translator to read again: a rebuild builds a fresh index, which no
 * trigger watched, so the record kept what the rebuild built the index
 * without, of what the index before it held (#2016, #2031). Each block's
 * record and trash row, its own list and the lists it stood in go once the
 * index holds none of them. A connection with no triggers installed names
 * nothing.
 */
export function nameDropped(db: Database, dropped: Dropped): void {
  if (dropped.blocks.length === 0 && dropped.lists.length === 0) return
  if (db.prepare(`SELECT 1 FROM temp.sqlite_master WHERE type = 'table' AND name = 'document_change'`).get() === undefined) return
  const name = db.prepare(`INSERT OR IGNORE INTO ${TABLE} (kind, id) VALUES (?, ?)`)
  db.transaction(() => {
    for (const id of dropped.blocks) for (const kind of ['block', 's:trash', 'list']) name.run(kind, id)
    for (const parent of dropped.lists) name.run('list', parent)
  })()
}

/** The document's record of what the session's writes change. */
export class DocumentTriggers {
  constructor(private readonly db: Database) {}

  /** Start recording on the connection. */
  install(): void {
    const db = this.db
    ensureRelabelMark(db)
    db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID`)
    for (const watch of WATCHED) {
      for (const event of EVENTS) {
        const { when, body } = triggerOf(db, watch, event)
        db.exec(
          `CREATE TEMP TRIGGER IF NOT EXISTS ${triggerName(watch.table, event)} AFTER ${event.toUpperCase()} ON main.${watch.table} ${when} BEGIN ${body} END`,
        )
      }
    }
    // The blocks whose place in a long list changed, which the translator's copy of the list takes (#1978).
    installListFeed(db)
  }

  /** Stop recording; what wasn't drained goes. */
  uninstall(): void {
    if (!this.db.open) return
    for (const watch of WATCHED) for (const event of EVENTS) this.db.exec(`DROP TRIGGER IF EXISTS temp.${triggerName(watch.table, event)}`)
    this.db.exec(`DROP TABLE IF EXISTS ${TABLE}`)
    uninstallListFeed(this.db)
  }

  /** Whether anything was recorded since the last drain. */
  pending(): boolean {
    return this.db.open && statement(this.db, `SELECT 1 FROM ${TABLE} LIMIT 1`).get() !== undefined
  }

  /** The rows recorded since the last drain: what the translator has still to read of them. */
  count(): number {
    return this.db.open ? (statement(this.db, `SELECT COUNT(*) FROM ${TABLE}`, { pluck: true }).get() as number) : 0
  }

  /** What was recorded since the last drain, and forget it. */
  drain(): DocumentChanges {
    const out: DocumentChanges = new Map()
    if (!this.db.open) return out
    const rows = statement(this.db, `SELECT kind, id FROM ${TABLE}`, { raw: true }).all() as Array<[string, string]>
    if (rows.length === 0) return out
    statement(this.db, `DELETE FROM ${TABLE}`).run()
    for (const [kind, id] of rows) {
      let ids = out.get(kind)
      if (ids === undefined) out.set(kind, (ids = new Set()))
      ids.add(id)
    }
    return out
  }

  /** Record every block, list and settings row the index holds: the document is read again whole. */
  everything(): void {
    const db = this.db
    db.exec(`INSERT OR IGNORE INTO ${TABLE} (kind, id) SELECT 'block', id FROM main.blocks`)
    db.exec(`INSERT OR IGNORE INTO ${TABLE} (kind, id) SELECT DISTINCT 'list', ifnull(parent_id, '') FROM main.placements`)
    db.exec(`INSERT OR IGNORE INTO ${TABLE} (kind, id) SELECT DISTINCT 'tagName', tag FROM main.tag_properties`)
    for (const watch of WATCHED) {
      for (const { kind, id } of watch.names('new')) {
        if (!kind.startsWith('s:') || watch.only !== undefined) continue
        db.exec(`INSERT OR IGNORE INTO ${TABLE} (kind, id) SELECT DISTINCT '${kind}', ${id.replace('new.', 'r.')} FROM main.${watch.table} r`)
      }
    }
  }
}
