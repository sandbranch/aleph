// The index in the document's form (EA13, docs/plans/ea13-devices-in-sync.md,
// §2): what a bucket keeps of a block, a child list and a settings row, read
// from the index as the files would write them. The translator and the seed
// both read through here, so a document the session wrote and one seeded
// from the files it saved hold the same.
//
// The document keeps what the files hold, and no more: a field row with no
// value, or one whose definition is in the trash, a held trash row, the
// times a settings row keeps for itself, and a time's seconds are the
// index's own. A name one
// block shows of another is the document's by id (§2, Labels derived): a
// mention whose label follows its node is `[[id:X]]`, a value naming a node
// `{ ref }`, a trail's end its id, a tag its tag block's id.

import type { Database } from 'better-sqlite3'
import { flattenOrgLabel, parsePropertyValues } from '@aleph/org'
import { CODE_KIND,
  DAYS_BLOCK_ID,
  DOCUMENT_ROOTS,
  FAVORITES_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  TAGS_BLOCK_ID,
  formatOrgLink,
  labelOf,
  parseOrgDate,
  type DocumentEntry,
  type DocumentField,
  type DocumentValue, present } from '@aleph/shared'
import { textLinks } from '../db/links.js'
import { statement } from '../db/statements.js'
import { builtLineOfColumn, builtLineSql } from '../services/built-rows.js'
import { blockLabel } from '../services/code-blocks.js'
import { deferredLabelsFrom } from '../services/labels.js'
import { stripOrgLinks } from '../services/org-links.js'

/** A record's own key: a fact of its row, or a list of ids. */
export type OwnValue = string | number | string[]

/** A block as its bucket keeps it. */
export interface BlockRecord {
  /** Its row's facts, `hidden`, `places` and `lib`. */
  own: Record<string, OwnValue>
  /** Its tags, by the tag block's id, in id order. */
  tags: string[]
  /** Its fields, by definition id, or `key:<name>` for a field with none. */
  fields: Map<string, DocumentField>
}

/** A settings table the document keeps, by the block each row belongs to. */
export interface SettingsTable {
  table: string
  /** Its key's columns. */
  key: readonly string[]
  /** The column naming the block a row belongs to; null for the workspace's own rows. */
  owner: string | null
  /** The rows the files hold, when not all. */
  where?: string
  /** A column numbering a row among its owner's, kept as its rank. */
  rank?: string
  /**
   * The index keeps the rows `where` leaves out, for an undo, and a take that names their owner drops them: the
   * record can't tell a row the writer deleted from one it kept hidden, and a load of the files builds none.
   */
  undoKept?: boolean
}

/** Every settings table, in the order the seed writes them. */
export const SETTINGS: readonly SettingsTable[] = [
  { table: 'property_definitions', key: ['id'], owner: 'id' },
  // A binding names its tag by name; the document keeps the tag's id.
  { table: 'tag_properties', key: ['tag', 'property_id'], owner: 'tag', rank: 'position' },
  { table: 'tag_colors', key: ['tag_id'], owner: 'tag_id' },
  // A tag in the trash is left out of what a tag extends and of the tag its
  // children take, as the files leave it out: the index keeps the row for an
  // undo, and the next open rebuilds without it (EA4, `namesTrashedSchema`).
  { table: 'tag_extends', key: ['tag_id', 'parent_id'], owner: 'tag_id', rank: 'position', where: 'parent_id NOT IN (SELECT block_id FROM trash)', undoKept: true },
  { table: 'tag_tasks', key: ['tag_id'], owner: 'tag_id' },
  // A tag's `:TEXT_BY: formula`: its rows' text is built (docs/plans/built-text.md, D10).
  { table: 'tag_text_formulas', key: ['tag_id'], owner: 'tag_id' },
  { table: 'tag_clippings', key: ['tag_id'], owner: 'tag_id' },
  { table: 'tag_children', key: ['tag_id'], owner: 'tag_id', where: 'child_id NOT IN (SELECT block_id FROM trash)', undoKept: true },
  // A field's heading and switch per tag, by the field, the tag by its name
  // as the drawer names it (docs/plans/inverse-by-tag.md).
  { table: 'tag_field_settings', key: ['property_id', 'tag'], owner: 'property_id', rank: 'position' },
  { table: 'block_search_queries', key: ['block_id'], owner: 'block_id' },
  { table: 'block_trails', key: ['block_id'], owner: 'block_id' },
  { table: 'block_views', key: ['block_id'], owner: 'block_id' },
  // The trash's own entries; a row held under one is settled from it (EA4).
  { table: 'trash', key: ['block_id'], owner: 'block_id', where: 'root_id IS NULL' },
  { table: 'org_preamble', key: ['id'], owner: null },
  // The folder's `.aleph/` copies (EA13c, §9): a graph node's place, by its
  // node (a block's id, or `tag:<name>`), an image's width and a cover's
  // place in its band, by its row.
  { table: 'graph_node_positions', key: ['node_id'], owner: 'node_id' },
  { table: 'asset_widths', key: ['block_id', 'path'], owner: 'block_id' },
  { table: 'cover_positions', key: ['block_id', 'path'], owner: 'block_id' },
  // The workspace's settings, a row a setting by its path, each its own
  // owner: two settings changed apart both stand. The Library's view is one
  // of them, and its view row the index's own (`applyLibraryView`).
  { table: 'workspace_settings', key: ['key'], owner: 'key' },
]

/** The tables by name. */
export const SETTINGS_BY_TABLE: ReadonlyMap<string, SettingsTable> = new Map(SETTINGS.map(t => [t.table, t]))

/** The owner of a settings row kept under `key`: the whole key where it is the owner alone (a tag's graph node may hold a slash). */
export function ownerOf(table: SettingsTable, key: string): string {
  const slash = key.indexOf('/')
  return table.key.length === 1 || table.owner === null || slash < 0 ? key : key.slice(0, slash)
}

/** The columns no settings row keeps: its own times, and what the trash settles. */
export const NOT_KEPT = new Set(['created_at', 'updated_at', 'root_id'])

/** A time as the files write it: to the minute. */
const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000

/** The times a record keeps, which the files write to the minute. */
const TIMES = new Set(['created_at', 'updated_at', 'closed_at', 'last_repeat'])

/** A row's own facts, by the record's keys, in the order the seed writes them. */
export const OWN: readonly [column: string, key: string][] = [
  ['created_at', 'created'],
  ['updated_at', 'updated'],
  ['kind', 'kind'],
  ['note', 'note'],
  ['task_state', 'task'],
  ['closed_at', 'closed'],
  ['planning', 'planning'],
  ['code_header', 'code'],
  ['aliases', 'aliases'],
  ['template_source_id', 'templateSource'],
  ['last_repeat', 'repeat'],
  ['clip_place', 'clipPlace'],
  ['clip_document', 'clipDocument'],
  ['origin', 'origin'],
  ['changed_by', 'changedBy'],
  ['made_at', 'madeAt'],
  ['geo', 'geo'],
  ['radius', 'radius'],
  ['place_quiet', 'quiet'],
  ['role', 'role'],
  ['icon', 'icon'],
  ['cover', 'cover'],
]

interface BlockRow {
  content: string
  kind: string | null
  note: string
  template_tag: string | null
  [column: string]: string | number | null
}

/** A settings row as its bucket keeps it: its key in the table's map, and its value. */
export interface SettingsRow {
  key: string
  value: Record<string, string | number>
}


/** An id in a query's text: the shape every block id has. */
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g

/** Reads the index in the document's form. Names are read afresh at each `begin`. */
export class DocumentReader {
  private readonly tagIds = new Map<string, string>()
  private readonly columns = new Map<string, string[]>()
  /** Each block's depth in the calendar, as asked, kept for a read. */
  private calendar: Map<string, number | null> | null = null
  /**
   * The ids the search nodes' queries name, read once for a read: asked of
   * every query's text a calendar block at a time, the 760 blocks a paste of
   * three rows asked of at a million blocks cost 520 ms (EA15b part 20).
   */
  private queried: Set<string> | null = null

  constructor(private readonly db: Database) {}

  /** A new read: the names a tag or a label reads, and the calendar, may have changed since the last. */
  begin(): void {
    this.tagIds.clear()
    this.calendar = null
    this.queried = null
  }

  /** Whether a search node's query names `id`, its text holding it, as `instr` read each query: ids are UUIDs. */
  private namedByQuery(id: string): boolean {
    if (this.queried === null) {
      const ids = new Set<string>()
      for (const text of statement(this.db, 'SELECT query_json FROM block_search_queries', { pluck: true }).all() as string[]) {
        for (const m of text.matchAll(UUID)) ids.add(m[0])
      }
      this.queried = ids
    }
    return this.queried.has(id)
  }

  // --- blocks -----------------------------------------------------------------------

  /**
   * The block as its bucket keeps it; null for a block gone for good, one
   * its value's line holds whole, or a year, month or day the files leave
   * out for holding nothing.
   */
  block(id: string): BlockRecord | null {
    const db = this.db
    if (this.ownLine(id) !== null || this.leftOutOfCalendar(id)) return null
    const row = statement(
      db,
      'SELECT content, kind, note, task_state, closed_at, planning, code_header, aliases, template_tag, template_source_id, ' +
        'last_repeat, clip_place, clip_document, origin, changed_by, made_at, geo, radius, place_quiet, role, icon, cover, created_at, updated_at, ' +
        `${builtLineSql('blocks.id')} AS built_line FROM blocks WHERE id = ?`,
    ).get(id) as BlockRow | undefined
    if (row === undefined) return null
    const own: Record<string, OwnValue> = {}
    for (const [column, key] of OWN) {
      const v = row[column]
      if (v !== null && v !== undefined && v !== '') own[key] = TIMES.has(column) ? minute(Number(v)) : v
    }
    // The files write when a task closed while it is done (`CLOSED:`): a
    // merge can keep one device's tick undone and the other's time.
    if (row.task_state !== 'done') delete own['closed']
    this.ownText(id, row, own)
    if (row.template_tag !== null && row.template_tag !== '') own['templateTag'] = this.tagId(row.template_tag)

    // Its places: the Library's mark, or where a clone is written in full and the others.
    const places = this.places(id)
    if (places === 'lib') own['lib'] = 1
    else if (places !== null) own['places'] = places

    const hidden = statement(db, 'SELECT property_id FROM block_hidden_fields WHERE block_id = ? ORDER BY created_at, rowid', {
      pluck: true,
    }).all(id) as string[]
    if (hidden.length > 0) own['hidden'] = hidden
    // The Template rows taken out of it (docs/plans/template-rows-you-delete.md).
    const declined = statement(db, 'SELECT source_id FROM block_template_declines WHERE block_id = ? ORDER BY created_at, rowid', {
      pluck: true,
    }).all(id) as string[]
    if (declined.length > 0) own['templateDeleted'] = declined

    const tags = (statement(db, 'SELECT tag FROM block_tags WHERE block_id = ? AND implied = 0', { pluck: true }).all(id) as string[])
      .map(name => this.tagId(name))
      .sort()
    return { own, tags, fields: this.fields(id) }
  }

  /**
   * Each block's edited time as its record keeps it, to the minute, in one
   * statement by the primary key: what a change of the time alone reads
   * (#1931). A block the index doesn't hold is left out.
   */
  updatedTimes(ids: readonly string[]): Map<string, number> {
    const out = new Map<string, number>()
    if (ids.length === 0) return out
    const rows = statement(this.db, 'SELECT id, updated_at FROM blocks WHERE id IN (SELECT value FROM json_each(?))', { raw: true }).all(
      JSON.stringify(ids),
    ) as Array<[string, number]>
    for (const [id, at] of rows) out.set(id, minute(at))
    return out
  }

  /**
   * A block's text, in `own`: a built row's is its typed text, beside its
   * `:TEXT_BY:` (`textBy`: `typed`, or the building tag's id) and, once
   * building stopped, the `:TEXT:` it keeps (`typed`). Its built text is each
   * computer's own to build (docs/plans/built-text.md, D10).
   */
  private ownText(id: string, row: BlockRow, own: Record<string, OwnValue>): void {
    const line = builtLineOfColumn(row['built_line'])
    const text = this.text(line === undefined || line.stopped ? row.content : line.typed, row.kind)
    if (text !== '') own['text'] = text
    if (line === undefined) return
    if (line.stopped) own['textBy'] = 'typed'
    else if (line.by !== null) own['textBy'] = line.by
    if (line.stopped && line.typed !== row.content) own['typed'] = this.text(line.typed, row.kind)
  }

  /**
   * A block's text with each label that follows its node left out (§2,
   * Labels derived): the label is the node's name, or the name its typing
   * still defers its labels from. A code block's text holds no links.
   */
  text(content: string, kind: string | null): string {
    if (kind === CODE_KIND || !content.includes('[[id:')) return content
    let out = content
    for (const [linkKind, target] of textLinks(content)) {
      if (linkKind !== 'id') continue
      for (const label of this.following(target, blockLabel)) {
        const full = formatOrgLink(target, label)
        if (out.includes(full)) out = out.split(full).join(`[[id:${target}]]`)
      }
    }
    return out
  }

  /**
   * The names a label that follows `id` reads: a mention's and a trail's
   * end's, then a value's, each from its text now and the text its typing
   * still defers its labels from. A block whose names change has the rows
   * holding a label in one but not the other read again.
   */
  names(id: string): string {
    const value = (content: string, kind: string | null) => labelOf(content, kind, stripOrgLinks)
    return JSON.stringify([this.following(id, blockLabel).sort(), this.following(id, value).sort()])
  }

  /** The labels of `target` that follow it, read by `labelOf` from its text now and the text its labels still read. */
  private following(target: string, labelOf: (content: string, kind: string | null) => string): string[] {
    const row = statement(this.db, 'SELECT content, kind FROM blocks WHERE id = ?').get(target) as
      | { content: string; kind: string | null }
      | undefined
    if (row === undefined) return []
    const labels = [labelOf(row.content, row.kind)]
    const from = deferredLabelsFrom(this.db, target)
    if (from !== undefined) labels.push(labelOf(from, row.kind))
    return labels
  }

  /** A block's fields with values, in their order on it. */
  private fields(id: string): Map<string, DocumentField> {
    const rows = statement(
      this.db,
      `SELECT id, COALESCE(property_id, 'key:' || key) AS field, value FROM block_properties
        WHERE block_id = ? AND source != 'trashed' ORDER BY created_at, rowid`,
    ).all(id) as Array<{ id: string; field: string; value: string }>
    const out = new Map<string, DocumentField>()
    for (const r of rows) {
      const values = (
        statement(this.db, 'SELECT value, ref_block_id FROM block_property_values WHERE property_id = ? ORDER BY position, rowid').all(r.id) as Array<{
          value: string
          ref_block_id: string | null
        }>
      ).map(v => this.value(v.value, v.ref_block_id))
      if (values.length === 0 && r.value !== '') values.push(r.value)
      if (values.length === 0 || out.has(r.field)) continue
      out.set(r.field, { v: values, o: out.size })
    }
    return out
  }

  /**
   * A value: a text, or a node by id, its label kept only when it doesn't
   * follow the node. A value's label is the node's plain text (a code
   * block's title), and an empty one is the label a value is made with.
   * The file writes a label flattened, a file link its words (EA13d): a
   * label follows its node as the index holds it or as a load reads it.
   */
  private value(value: string, ref: string | null): DocumentValue {
    if (ref === null) return value
    const line = this.ownLine(ref)
    if (line !== null) return this.text(line, null)
    const flat = flattenOrgLabel(value)
    const follows =
      value === '' ||
      this.following(ref, (content, kind) => labelOf(content, kind, stripOrgLinks)).some(l => {
        const written = flattenOrgLabel(l)
        return l === value || written === value || written === flat
      })
    return follows ? { ref } : { ref, label: value }
  }

  /**
   * The line a value's block is written as, whole, when the line says
   * everything the block holds: the render's `ownLine`
   * (`org-sync/serialize-data.ts`), which `document.test.ts` holds this to.
   * The file names no id for such a block, and a load makes it a new one,
   * so the document keeps the line as the value, and no record for the
   * block. Null for a block the file writes with its id.
   */
  ownLine(id: string): string | null {
    const db = this.db
    const row = statement(
      db,
      'SELECT content, kind, note, template_tag, template_source_id FROM blocks WHERE id = ? AND id NOT IN (SELECT block_id FROM trash)',
    ).get(id) as { content: string; kind: string | null; note: string; template_tag: string | null; template_source_id: string | null } | undefined
    if (row === undefined) return null
    const content = row.content
    if (content.includes('\n')) return null
    // As the render's `ownLine`: a web link with its label is a line of its own (2026-11-17).
    if (!content.includes('[[id:') && !content.includes('[[file:') && !/\[\[https?:\/\//.test(content) && parseOrgDate(content) === null) return null
    const own = (v: string | null) => v !== null && v !== ''
    if (own(row.kind) || own(row.template_tag) || own(row.template_source_id) || row.note !== '') return null
    const facts = statement(
      db,
      `SELECT EXISTS (SELECT 1 FROM placements WHERE block_id = @id)
           OR EXISTS (SELECT 1 FROM placements WHERE parent_id = @id AND block_id NOT IN (SELECT block_id FROM trash))
           OR EXISTS (SELECT 1 FROM block_tags WHERE block_id = @id AND implied = 0)
           OR EXISTS (SELECT 1 FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = @id)
           OR EXISTS (SELECT 1 FROM blocks WHERE template_source_id = @id AND id NOT IN (SELECT block_id FROM trash))
           OR EXISTS (SELECT 1 FROM block_links l JOIN blocks s ON s.id = l.source_id
                       WHERE l.target = @id AND l.source_kind = 'block' AND l.kind = 'id'
                         AND (s.kind IS NULL OR s.kind != '${CODE_KIND}') AND s.id NOT IN (SELECT block_id FROM trash)) AS held,
         (SELECT count(*) FROM block_property_values WHERE ref_block_id = @id) AS holders`,
    ).get({ id }) as { held: number; holders: number }
    if (facts.held === 1 || facts.holders !== 1) return null
    const line = content.trim()
    const read = parsePropertyValues(line)
    const only = read[0]
    return only !== undefined && read.length === 1 && only[1] === null && only[0] === line ? line : null
  }

  /** The blocks holding a value that names `id`: its line is theirs while it is a value's own. */
  holdersOf(id: string): string[] {
    return statement(
      this.db,
      'SELECT DISTINCT bp.block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE v.ref_block_id = ?',
      { pluck: true },
    ).all(id) as string[]
  }

  /** Whether any value names `id`. */
  hasHolders(id: string): boolean {
    return statement(this.db, 'SELECT EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = ?)', { pluck: true }).get(id) === 1
  }

  /**
   * A tag's id from its name: the live tag block's, else one in the trash,
   * else the name itself. Of two blocks of one name (two devices made the
   * tag apart), the first under Tags, whose order every device shares and a
   * load reads the files in.
   */
  tagId(name: string): string {
    let id = this.tagIds.get(name)
    if (id === undefined) {
      id =
        (statement(
          this.db,
          `SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.content = ?
            ORDER BY b.id IN (SELECT block_id FROM trash), p.position, p.rowid LIMIT 1`,
          { pluck: true },
        ).get(name) as string | undefined) ?? `name:${name}`
      this.tagIds.set(name, id)
    }
    return id
  }

  /** Every id a tag's name could name: each tag block of that name, live or in the trash, and the name itself. */
  tagOwners(name: string): string[] {
    const ids = statement(
      this.db,
      `SELECT b.id FROM placements p JOIN blocks b ON b.id = p.block_id WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.content = ?`,
      { pluck: true },
    ).all(name) as string[]
    return [...ids, `name:${name}`]
  }

  /** A tag's name from the id `tagId` gave. */
  tagName(id: string): string | null {
    if (id.startsWith('name:')) return id.slice(5)
    return (statement(this.db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string | undefined) ?? null
  }

  // --- lists ------------------------------------------------------------------------

  /** A parent's child list, in order; the roots' under ''. The Library keeps none, and the calendar none of what the files leave out. */
  list(parent: string): DocumentEntry[] {
    let rows = (
      parent === DOCUMENT_ROOTS
        ? statement(this.db, 'SELECT block_id, is_reference FROM placements WHERE parent_id IS NULL ORDER BY position, rowid').all()
        : statement(this.db, 'SELECT block_id, is_reference FROM placements WHERE parent_id = ? ORDER BY position, rowid').all(parent)
    ) as Array<{ block_id: string; is_reference: number }>
    const depth = parent === DAYS_BLOCK_ID ? 0 : this.calendarDepth(parent)
    if (depth !== null && depth < 3) rows = rows.filter(r => !this.emptyCalendar(r.block_id, depth + 1))
    return rows.map(r => (r.is_reference === 1 ? { b: r.block_id, r: 1 } : { b: r.block_id }))
  }

  // --- the calendar the files leave out ----------------------------------------------

  /** Where `id` stands in the calendar: 1 for a year under it, 2 for a month, 3 for a day; null anywhere else. */
  calendarDepth(id: string): number | null {
    // Walked up from the block, its places sought by its id: listing the
    // Calendar's every year, month and day at each pass cost every write
    // the workspace's days (EA13d, 5 ms a typed word at 100,000 blocks).
    const cache = (this.calendar ??= new Map())
    const known = cache.get(id)
    if (known !== undefined) return known
    // A block in two places of the calendar stands at the shallower.
    const depth = statement(
      this.db,
      `SELECT CASE
         WHEN EXISTS (SELECT 1 FROM placements p1 WHERE p1.block_id = @id AND p1.parent_id = @days) THEN 1
         WHEN EXISTS (SELECT 1 FROM placements p2 CROSS JOIN placements p1 ON p1.block_id = p2.parent_id
                      WHERE p2.block_id = @id AND p1.parent_id = @days) THEN 2
         WHEN EXISTS (SELECT 1 FROM placements p3 CROSS JOIN placements p2 ON p2.block_id = p3.parent_id
                      CROSS JOIN placements p1 ON p1.block_id = p2.parent_id WHERE p3.block_id = @id AND p1.parent_id = @days) THEN 3
       END`,
      { pluck: true },
    ).get({ id, days: DAYS_BLOCK_ID }) as number | null
    cache.set(id, depth)
    return depth
  }

  /** A year, month or day the files leave out: the writer's calendar pruning (`@aleph/org`'s `isEmptyCalendarSubtree`). */
  private leftOutOfCalendar(id: string): boolean {
    const depth = this.calendarDepth(id)
    return depth !== null && this.emptyCalendar(id, depth)
  }

  /**
   * Whether a calendar block holds nothing worth writing: nothing links to
   * it, it carries nothing of its own, it stands in one place, and below it
   * a day holds no row.
   */
  emptyCalendar(id: string, depth: number): boolean {
    const held = statement(
      this.db,
      `SELECT EXISTS (SELECT 1 FROM block_links l JOIN blocks s ON s.id = l.source_id
                       WHERE l.target = @id AND l.source_kind = 'block' AND l.kind = 'id'
                         AND (s.kind IS NULL OR s.kind != '${CODE_KIND}') AND s.id NOT IN (SELECT block_id FROM trash))
           OR EXISTS (SELECT 1 FROM block_trails WHERE from_id = @id OR to_id = @id)
           OR EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = @id)
           OR EXISTS (SELECT 1 FROM blocks WHERE id = @id AND note != '')
           OR (SELECT count(*) FROM placements WHERE block_id = @id AND parent_id IS NOT NULL) > 1
           OR EXISTS (SELECT 1 FROM block_tags WHERE block_id = @id AND implied = 0)
           OR EXISTS (SELECT 1 FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id = @id)
           OR EXISTS (SELECT 1 FROM block_hidden_fields WHERE block_id = @id)
           OR EXISTS (SELECT 1 FROM block_template_declines WHERE block_id = @id)
           OR EXISTS (SELECT 1 FROM block_views WHERE block_id = @id)`,
      { pluck: true },
    ).get({ id }) as number
    if (held === 1 || this.namedByQuery(id)) return false
    const kids = statement(this.db, 'SELECT block_id FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash)', {
      pluck: true,
    }).all(id) as string[]
    if (depth >= 3) return kids.length === 0
    return kids.every(k => this.emptyCalendar(k, depth + 1))
  }

  /** The calendar blocks above `id`, nearest first, up to the Calendar: whether one is written follows what is under it. */
  calendarAbove(id: string): string[] {
    const up = statement(
      this.db,
      `SELECT p1.parent_id AS a, p2.parent_id AS b, p3.parent_id AS c FROM placements p1
         LEFT JOIN placements p2 ON p2.block_id = p1.parent_id
         LEFT JOIN placements p3 ON p3.block_id = p2.parent_id
        WHERE p1.block_id = ?`,
      { raw: true },
    ).all(id) as Array<[string | null, string | null, string | null]>
    // The place that leads to the Calendar: a block filed in the Library stands there too.
    for (const [a, b, c] of up) {
      if (a === DAYS_BLOCK_ID) return []
      if (b === DAYS_BLOCK_ID) return [present(a)]
      if (c === DAYS_BLOCK_ID) return [present(a), present(b)]
    }
    return []
  }

  /**
   * A block's places as its record keeps them: 'lib' for a clone the Library
   * holds, written in full there wherever else it stands; null for one
   * place. Else the parent its heading is written under, then the others by
   * id: the writer writes it under the first place made whose parent is out
   * of the trash, a pin last (a definition under Properties), and a load makes the
   * others in the order the files and the trash file name them, which the
   * document leaves out.
   */
  places(id: string): 'lib' | string[] | null {
    const parents = statement(
      this.db,
      'SELECT parent_id, parent_id IN (SELECT block_id FROM trash) AS trashed FROM placements WHERE block_id = ? AND parent_id IS NOT NULL ORDER BY rowid',
      { raw: true },
    ).all(id) as Array<[string, number]>
    if (parents.some(([p]) => p === LIBRARY_BLOCK_ID)) return 'lib'
    if (parents.length < 2) return null
    const definition = statement(this.db, 'SELECT 1 FROM property_definitions WHERE id = ?', { pluck: true }).get(id) !== undefined
    const live = parents.filter(([, trashed]) => trashed === 0).map(([p]) => p)
    const home = definition ? PROPERTIES_BLOCK_ID : (live.find(p => p !== FAVORITES_BLOCK_ID) ?? live[0])
    const others = parents.map(([p]) => p).filter(p => p !== home).sort()
    return home === undefined ? others : [home, ...others]
  }

  // --- settings ---------------------------------------------------------------------

  /** The rows of `table` that belong to `owner` (a block's id, or '' for the workspace's), by their key. */
  settings(table: SettingsTable, owner: string, whole = false): SettingsRow[] {
    const where = table.where === undefined || (whole && table.undoKept === true) ? '' : ` AND ${table.where}`
    let rows: Array<Record<string, unknown>>
    if (table.owner === null) {
      rows = statement(this.db, `SELECT * FROM ${table.table} WHERE 1${where}`).all() as Array<Record<string, unknown>>
    } else {
      // The Library's view is a setting's (EA13c), which the document keeps.
      if (table.table === 'block_views' && owner === LIBRARY_BLOCK_ID) return []
      // A binding names its tag by name: its rows are the tag block's that name names.
      const by = table.table === 'tag_properties' ? this.tagName(owner) : owner
      if (by === null || (table.table === 'tag_properties' && this.tagId(by) !== owner)) return []
      rows = statement(this.db, `SELECT * FROM ${table.table} WHERE ${table.owner} = ?${where}`).all(by) as Array<Record<string, unknown>>
    }
    if (table.rank !== undefined) {
      const rank = table.rank
      const last = present(table.key.at(-1))
      rows.sort((a, b) => Number(a[rank]) - Number(b[rank]) || (String(a[last]) < String(b[last]) ? -1 : String(a[last]) > String(b[last]) ? 1 : 0))
    }
    const value = this.columnsOf(table)
    return rows.map((row, i) => {
      const key = table.key.map(c => (c === table.owner ? owner : String(row[c])))
      const v: Record<string, string | number> = {}
      for (const c of value) {
        const x = row[c]
        if (x === null || x === undefined) continue
        v[c] = c === table.rank ? i : c === 'trashed_at' ? minute(Number(x)) : (x as string | number)
      }
      if (table.table === 'block_trails') this.trailLabels(v)
      return { key: table.owner === null ? DOCUMENT_ROOTS : key.join('/'), value: v }
    })
  }

  /** A trail's ends keep their labels only where they don't follow their node, as a mention's (TQ3). */
  private trailLabels(v: Record<string, string | number>): void {
    for (const end of ['from', 'to'] as const) {
      const id = v[`${end}_id`]
      if (typeof id === 'string' && this.following(id, blockLabel).includes(String(v[`${end}_label`]))) delete v[`${end}_label`]
    }
  }

  /** A table's columns a settings row keeps: all but its key's and its own times. */
  private columnsOf(table: SettingsTable): string[] {
    let cols = this.columns.get(table.table)
    if (cols === undefined) {
      cols = (this.db.prepare(`SELECT name FROM pragma_table_info(?, 'main')`).pluck().all(table.table) as string[]).filter(
        c => !table.key.includes(c) && !NOT_KEPT.has(c),
      )
      this.columns.set(table.table, cols)
    }
    return cols
  }
}
