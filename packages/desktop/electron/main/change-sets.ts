// What each write changed, for the windows (EA6,
// docs/plans/ea6-every-write-says-what-it-changed.md).
//
// Temporary triggers, as the org writer's (`org-sync/org-writer.ts`), record
// the ids each written row names into `temp.change_set`: its own columns, old
// and new, and two facts only the moment of the write knows, a block's first
// place or its last, and a tag block's name before a rename. The drain, at
// the end of a call or of the writes made outside one (`ipc/graph-changed.ts`),
// reads them and names what changed with them, from the index as the writes
// left it: a value's holder, a trashed block's parents, children, links and
// tags, a stand-in's target, a value's node, the links of a block placed, a
// tag's carriers when its fields or lineage change, the tags a tag whose
// carriers changed extends. A row the writes took away named its own ids as it went, so the
// drain never needs it.
//
// The triggers and their table live in the connection that writes the index,
// need no migration, and go when it closes. A rollback takes their rows with
// it, and an update that changes no column records nothing, so a write that
// changed nothing names nothing.
//
// With `ALEPH_VERIFY_CHANGES=1`, each drain is held against a diff of the
// tables since the last one (`change-set-check.ts`).

import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID, FORMULA_KIND, TAGS_BLOCK_ID, type ChangeSet, type ChangeSetGlobal } from '@aleph/shared'
import { statement } from './db/statements.js'
import { ChangeSetCheck } from './change-set-check.js'
import { settleCounts } from './services/kept-counts.js'
import { drainBuilds } from './services/built-settle.js'
import { settlePins } from './services/place-pins.js'
import { settleGraph } from './services/graph-kept.js'
import { deferredLabelsFrom } from './services/labels.js'
import { quoteIdent } from './db/sql.js'

/**
 * A change set as the drain names it; the sender numbers it and names its
 * windows. `renamed` is the semantic index's alone (EA9,
 * docs/plans/ea9-semantic-index-by-change.md), and `followers` the kept
 * searches': the session takes them off before the windows hear the rest.
 */
export type ChangeSetBody = Omit<ChangeSet, 'seq' | 'from'> & {
  /** Blocks whose text or kind changed: the rows under them read their label in a document. */
  renamed?: string[]
  /**
   * The holders in `fields` named only because the label their value follows
   * changed with its node's name (EA15b part 2): a kept search's clause reads
   * the node, which the change set that changed it named.
   */
  followers?: string[]
  /** The years whose days the Calendar's kept list reads again (`services/days-kept.ts`); the main process's alone, taken off before the windows hear the rest. */
  daysIn?: { calendar: boolean; years: string[] }
  /**
   * Blocks that are formulas or were, whose text or kind changed, made,
   * deleted, trashed or restored: the formulas' keeper reads them again
   * (`services/formula-kept.ts`, FX2); the main process's alone, taken off
   * before the windows hear the rest.
   */
  formulaRows?: string[]
  /** Definitions whose settings changed, came or went: the formulas' keeper reads them again (FX4); the main process's alone, as `formulaRows`. */
  formulaDefs?: string[]
  /** Tag blocks moved under Tags, or whose links of Extends or task setting changed: the formulas' keeper reads their tags' lists again (FX4); the main process's alone. */
  formulaTags?: string[]
}

/**
 * What a trigger records, each with an id: what a written row names by its
 * own columns.
 */
export type RawKind =
  /** A block's own row: a column besides its edited time changed, or it came or went. */
  | 'block'
  /** A block whose edited time moved (backlog #1910): alone, it names the block in `edited`. */
  | 'edited'
  /** A block's kind or its PDF: a code block's links make no mention and no stand-in, a quote is a clipping. */
  | 'kind'
  /** A block whose text or kind changed: the semantic pass reads the rows under it again. */
  | 'label'
  /** A block that is a formula or was, whose text or kind changed, made, deleted, trashed or restored (FX2). */
  | 'formula'
  /** A block whose text changed from or to a date's shape (`2026-09-30 …`): a day's date may change with it. */
  | 'dayText'
  /** A block ticked, unticked or given a box: its parents count their tasks again (a row's "2/5"). */
  | 'task'
  /** A parent whose child list or view changed; '' for the roots. */
  | 'list'
  /** A block placed, moved or unplaced. */
  | 'place'
  /** A block that took its first place or lost its last: its tags' carriers changed. */
  | 'placed'
  /** A stand-in's target: a text that became one link, whole, or stopped being one. */
  | 'places'
  /** A block in or out of the trash. */
  | 'trash'
  /** A block whose tags changed. */
  | 'tags'
  /** A tag taken or lost. */
  | 'tagName'
  /** A tag whose fields changed, or a tag block's name before and after a rename. */
  | 'tagSchema'
  /** A tag block whose lineage or task setting changed, or which came or went under Tags. */
  | 'tagBlock'
  /** A block whose fields changed. */
  | 'fields'
  /** A value's field row: the drain names its holder. */
  | 'value'
  /** The node a value names. */
  | 'valueRef'
  /** A link's target. */
  | 'refs'
  /** A search node's query or a trail's question. */
  | 'query'
  /** A definition's settings. */
  | 'definition'
  /**
   * A definition whose default, switch to take the row above's, or variable
   * changed: whether its carriers' empty fields fill as a tag comes
   * (`RowFacts.fills`).
   */
  | 'fillSetting'
  /** `tag-settings`. */
  | 'global'

/** The ids recorded since the last drain, by kind. */
export type RawChanges = Map<RawKind, Set<string>>

const TABLE = 'temp.change_set'
const EVENTS = ['insert', 'update', 'delete'] as const
type Row = 'old' | 'new'

/** One id a trigger records: an expression over the row, and when it applies. */
interface Name {
  kind: RawKind
  id: string
  when?: string
}

interface Watch {
  table: string
  /** What every row names, the old and the new alike. */
  names: (r: Row) => Name[]
  /** What an event's rows name besides. */
  insert?: Name[]
  update?: Name[]
  delete?: Name[]
  /**
   * A column whose change alone is named apart, by an `update` name of its
   * own: an update names what every row names (`names`) only when another
   * column changed (`whenOthersChanged`).
   */
  apart?: string
}

const UNDER_TAGS = (id: string) =>
  `EXISTS (SELECT 1 FROM main.placements WHERE block_id = ${id} AND parent_id = '${TAGS_BLOCK_ID}')`
/** A placement that took another block. */
const REPOINTED = 'old.block_id IS NOT new.block_id'
const NEW_BLOCK = 'new.block_id'
const NO_OTHER_PLACE = (r: Row) =>
  `NOT EXISTS (SELECT 1 FROM main.placements p WHERE p.block_id = ${r}.block_id` + (r === 'new' ? ' AND p.id != new.id)' : ')')

/** The tables a window shows, and what each row names. */
const WATCHED: readonly Watch[] = [
  {
    table: 'blocks',
    names: r => [{ kind: 'block', id: `${r}.id` }],
    // A write of the edited time alone, as a field's value written makes on
    // its holder, names the block in `edited` and nothing else (#1910).
    apart: 'updated_at',
    // A reload writes a row again by deleting and inserting it, so a task row
    // inserted names its parents' counts as a change of its state does.
    insert: [
      { kind: 'task', id: 'new.id', when: 'new.task_state IS NOT NULL' },
      // A take or a reload writes a row with its Made at already set: its place follows, as on a stamp.
      { kind: 'refs', id: 'new.made_at', when: 'new.made_at IS NOT NULL' },
      { kind: 'formula', id: 'new.id', when: `new.kind = '${FORMULA_KIND}'` },
      // A node's icon draws wherever its name does: every window reads the icons again.
      { kind: 'global', id: "'looks'", when: 'new.icon IS NOT NULL' },
    ],
    delete: [
      { kind: 'global', id: "'looks'", when: 'old.icon IS NOT NULL' },
      { kind: 'refs', id: 'old.made_at', when: 'old.made_at IS NOT NULL' },
      { kind: 'formula', id: 'old.id', when: `old.kind = '${FORMULA_KIND}'` },
    ],
    update: [
      { kind: 'edited', id: 'new.id', when: 'old.updated_at IS NOT new.updated_at' },
      {
        kind: 'formula',
        id: 'new.id',
        when: `(old.kind IS '${FORMULA_KIND}' OR new.kind IS '${FORMULA_KIND}') AND (old.content IS NOT new.content OR old.kind IS NOT new.kind)`,
      },
      { kind: 'kind', id: 'new.id', when: 'old.kind IS NOT new.kind OR old.clip_document IS NOT new.clip_document' },
      { kind: 'label', id: 'new.id', when: 'old.content IS NOT new.content OR old.kind IS NOT new.kind' },
      {
        kind: 'dayText',
        id: 'new.id',
        when:
          "old.content IS NOT new.content AND (old.content GLOB '*[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] *' OR new.content GLOB '*[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9] *')",
      },
      { kind: 'task', id: 'new.id', when: 'old.task_state IS NOT new.task_state' },
      { kind: 'global', id: "'looks'", when: 'old.icon IS NOT new.icon' },
      // A row's Made at names its place, as a link names its target: the
      // place's references and whether it's an orphan follow it.
      { kind: 'refs', id: 'old.made_at', when: 'old.made_at IS NOT new.made_at' },
      { kind: 'refs', id: 'new.made_at', when: 'old.made_at IS NOT new.made_at' },
      // A tag's name is its carriers' link to it: their fields follow it.
      ...(['old', 'new'] as const).map(r => ({
        kind: 'tagSchema' as const,
        id: `${r}.content`,
        when: `old.content IS NOT new.content AND ${UNDER_TAGS('new.id')}`,
      })),
    ],
  },
  {
    table: 'placements',
    names: r => [
      { kind: 'list', id: `ifnull(${r}.parent_id, '')` },
      { kind: 'place', id: `${r}.block_id` },
      { kind: 'tagBlock', id: `${r}.block_id`, when: `${r}.parent_id = '${TAGS_BLOCK_ID}'` },
    ],
    insert: [{ kind: 'placed', id: NEW_BLOCK, when: NO_OTHER_PLACE('new') }],
    update: [
      // A place that takes another block (a dissolve's copy, its undo) draws
      // that block's row and tags where it drew the other's.
      { kind: 'block', id: NEW_BLOCK, when: REPOINTED },
      { kind: 'tags', id: NEW_BLOCK, when: REPOINTED },
      { kind: 'placed', id: 'old.block_id', when: `${REPOINTED} AND ${NO_OTHER_PLACE('old')}` },
      { kind: 'placed', id: NEW_BLOCK, when: `${REPOINTED} AND ${NO_OTHER_PLACE('new')}` },
    ],
    delete: [{ kind: 'placed', id: 'old.block_id', when: NO_OTHER_PLACE('old') }],
  },
  {
    table: 'trash',
    names: r => [{ kind: 'trash', id: `${r}.block_id` }],
    // A formula trashed or restored: the formulas' keeper reads it again (FX2).
    insert: [{ kind: 'formula', id: 'new.block_id', when: `EXISTS (SELECT 1 FROM main.blocks WHERE id = new.block_id AND kind = '${FORMULA_KIND}')` }],
    delete: [{ kind: 'formula', id: 'old.block_id', when: `EXISTS (SELECT 1 FROM main.blocks WHERE id = old.block_id AND kind = '${FORMULA_KIND}')` }],
  },
  { table: 'block_tags', names: r => [{ kind: 'tags', id: `${r}.block_id` }, { kind: 'tagName', id: `${r}.tag` }] },
  { table: 'block_properties', names: r => [{ kind: 'fields', id: `${r}.block_id` }] },
  { table: 'block_hidden_fields', names: r => [{ kind: 'fields', id: `${r}.block_id` }] },
  {
    table: 'block_property_values',
    names: r => [
      { kind: 'value', id: `${r}.property_id` },
      { kind: 'valueRef', id: `${r}.ref_block_id` },
    ],
  },
  // A view orders its block's list, and its row carries it (the View panel
  // reads it there): a view settled with no write to the block, as Delete for
  // good settles one on a field gone, names the row too.
  {
    table: 'block_views',
    names: r => [
      { kind: 'list', id: `${r}.block_id` },
      { kind: 'block', id: `${r}.block_id` },
    ],
  },
  { table: 'block_search_queries', names: r => [{ kind: 'query', id: `${r}.block_id` }] },
  { table: 'block_trails', names: r => [{ kind: 'query', id: `${r}.block_id` }] },
  // A built row's typed text and its parts, which its facts carry (docs/plans/built-text.md, D11).
  { table: 'built_rows', names: r => [{ kind: 'block', id: `${r}.block_id` }] },
  {
    table: 'block_links',
    names: r => [
      { kind: 'refs', id: `${r}.target` },
      { kind: 'places', id: `${r}.target`, when: `${r}.sole = 1 AND ${r}.source_kind = 'block' AND ${r}.kind IN ('id', 'ref')` },
      // A row's References list the clippings of the PDF it links.
      { kind: 'refs', id: `${r}.source_id`, when: `${r}.kind = 'file' AND ${r}.source_kind = 'block'` },
    ],
  },
  {
    table: 'property_definitions',
    names: r => [{ kind: 'definition', id: `${r}.id` }],
    update: [
      {
        kind: 'fillSetting',
        id: 'new.id',
        when: 'old.from_parent IS NOT new.from_parent OR old.default_value IS NOT new.default_value OR old.set_by IS NOT new.set_by',
      },
    ],
  },
  // A binding: the tag's carriers' fields, and the tags its definition's References list.
  {
    table: 'tag_properties',
    names: r => [
      { kind: 'tagSchema', id: `${r}.tag` },
      { kind: 'refs', id: `${r}.property_id` },
    ],
  },
  { table: 'tag_extends', names: r => [{ kind: 'tagBlock', id: `${r}.tag_id` }, { kind: 'tagBlock', id: `${r}.parent_id` }] },
  { table: 'tag_tasks', names: r => [{ kind: 'tagBlock', id: `${r}.tag_id` }] },
  // A tag's Text: the formulas' keeper hears the tag, and the windows its settings, which draw its formula row under Text.
  { table: 'tag_text_formulas', names: r => [{ kind: 'tagBlock', id: `${r}.tag_id` }, { kind: 'global', id: "'tag-settings'" }] },
  { table: 'tag_colors', names: () => [{ kind: 'global', id: "'tag-settings'" }] },
  { table: 'tag_clippings', names: () => [{ kind: 'global', id: "'tag-settings'" }] },
  { table: 'tag_children', names: () => [{ kind: 'global', id: "'tag-settings'" }] },
  // A field's heading and switch per tag (docs/plans/inverse-by-tag.md): the definition, read again.
  { table: 'tag_field_settings', names: r => [{ kind: 'definition', id: `${r}.property_id` }] },
]

/** The table's columns, as they stand at install: a column added later is read with the rest. */
const columnsOf = (db: Database, table: string): string[] =>
  db.prepare(`SELECT name FROM pragma_table_info(?, 'main')`).pluck().all(table) as string[]

/** Whether one of `columns` changed. */
const anyChanged = (columns: readonly string[]): string => columns.map(c => `old."${quoteIdent(c)}" IS NOT new."${quoteIdent(c)}"`).join(' OR ')

/** An update's condition: a column changed. One that writes what was there records nothing. */
function whenChanged(db: Database, table: string): string {
  return `WHEN ${anyChanged(columnsOf(db, table))}`
}

/** A column besides `apart` changed: what every row names, on an update of a table that names one column apart. */
function whenOthersChanged(db: Database, table: string, apart: string): string {
  return anyChanged(columnsOf(db, table).filter(c => c !== apart))
}

/** An update's names: what every row names, held to a column besides `apart` changing when the table names one apart. */
function updateNames(db: Database, watch: Watch): Name[] {
  const own = (['new', 'old'] as const).flatMap(r => watch.names(r))
  if (watch.apart === undefined) return own
  const others = whenOthersChanged(db, watch.table, watch.apart)
  return own.map(n => ({ ...n, when: n.when === undefined ? others : `(${n.when}) AND (${others})` }))
}

/**
 * One insert per name. No conflict clause: an upsert's own ON CONFLICT
 * overrides the trigger's, so the trigger checks for the row itself.
 */
function record({ kind, id, when }: Name): string {
  return (
    `INSERT INTO ${TABLE} (kind, id) SELECT '${kind}', ${id} WHERE ${id} IS NOT NULL ` +
    (when === undefined ? '' : `AND (${when}) `) +
    `AND NOT EXISTS (SELECT 1 FROM ${TABLE} WHERE kind = '${kind}' AND id = ${id});`
  )
}

const triggerName = (table: string, event: string) => `change_set_${quoteIdent(table)}_${quoteIdent(event)}`

/** Ids as one JSON list, for `json_each`. */
const list = (ids: Iterable<string>) => JSON.stringify([...ids])

/** The column a statement reads for ids bound as JSON, nulls left out; nothing for none. */
function lookup(db: Database, sql: string, ids: Iterable<string>): string[] {
  const bound = [...ids]
  if (bound.length === 0) return []
  return (statement(db, sql, { pluck: true }).all(list(bound)) as Array<string | null>).filter((id): id is string => id !== null)
}

const IN = 'IN (SELECT value FROM json_each(?))'

/** The years whose days a change set touches: a year named, a named month's year, a day's year when its text changed. */
const YEARS_NAMED = `
  SELECT y.block_id FROM json_each(@lists) j CROSS JOIN placements y ON y.block_id = j.value WHERE y.parent_id = @days
  UNION SELECT y.block_id FROM json_each(@lists) j CROSS JOIN placements m ON m.block_id = j.value
    CROSS JOIN placements y ON y.block_id = m.parent_id WHERE y.parent_id = @days
  UNION SELECT y.block_id FROM json_each(@texts) j CROSS JOIN placements d ON d.block_id = j.value
    CROSS JOIN placements m ON m.block_id = d.parent_id CROSS JOIN placements y ON y.block_id = m.parent_id WHERE y.parent_id = @days`

/**
 * The calendar's days (`listCalendarDays`) a change names: a list of the
 * Calendar, a year or a month changed (a day, month or year came, went or
 * moved), or a day's heading changed its date, which only an edit outside
 * Aleph makes. The years whose days to read again, and whether the Calendar's
 * own list of years changed; null when the days are as they were.
 */
function daysNamed(db: Database, lists: ReadonlySet<string>, texts: ReadonlySet<string>): NonNullable<ChangeSetBody['daysIn']> | null {
  const named = [...lists].filter(id => id !== '')
  const calendar = lists.has(DAYS_BLOCK_ID)
  const years =
    named.length === 0 && texts.size === 0
      ? []
      : (statement(db, YEARS_NAMED, { pluck: true }).all({ lists: list(named), texts: list(texts), days: DAYS_BLOCK_ID }) as string[])
  return calendar || years.length > 0 ? { calendar, years } : null
}

/**
 * Name what changed with the rows the triggers recorded, from the index as
 * the writes left it. `change-sets.test.ts` holds it against what each write
 * changed in what a window shows.
 */
function nameWhatChanged(db: Database, raw: RawChanges): ChangeSetBody {
  const get = (kind: RawKind): ReadonlySet<string> => raw.get(kind) ?? new Set()
  const blocks = new Set(get('block'))
  const lists = new Set(get('list'))
  const places = new Set([...get('place'), ...get('places')])
  const tagNames = new Set(get('tagName'))
  const fields = new Set(get('fields'))
  const refs = new Set(get('refs'))
  const globals = new Set(get('global') as ReadonlySet<ChangeSetGlobal>)
  const add = (into: Set<string>, ids: Iterable<string>) => {
    for (const id of ids) into.add(id)
  }

  // A value names its holder, and the node it names.
  add(fields, lookup(db, `SELECT block_id FROM block_properties WHERE id ${IN}`, get('value')))
  // A task's box: each parent counts its tasks again, the count its row draws.
  add(lists, lookup(db, `SELECT ifnull(parent_id, '') FROM placements WHERE block_id ${IN}`, get('task')))
  const valueRefs = new Set(get('valueRef'))

  // Blocks that may be stand-ins whose places changed: a block placed, a
  // parent whose rows changed (a link alone on a row counts while nothing is
  // under it), one whose kind or tags changed (a code block or a tagged row
  // is none), the trash's.
  const standIns = new Set([...get('place'), ...get('kind'), ...get('tags'), ...[...get('list')].filter(id => id !== '')])

  // A block in or out of the trash: its parents' lists, its children's
  // places, the references of what it links to and what its values name,
  // its tags' carriers.
  const trashed = get('trash')
  if (trashed.size > 0) {
    globals.add('trash')
    add(blocks, trashed)
    const parents = lookup(db, `SELECT ifnull(parent_id, '') FROM placements WHERE block_id ${IN}`, trashed)
    const children = lookup(db, `SELECT block_id FROM placements WHERE parent_id ${IN}`, trashed)
    add(lists, parents)
    add(places, children)
    add(standIns, [...trashed, ...parents.filter(id => id !== ''), ...children])
    add(refs, lookup(db, `SELECT target FROM block_links WHERE source_kind = 'block' AND source_id ${IN}`, trashed))
    // And the place a row was made at, which it names (docs/plans/where-made.md).
    add(refs, lookup(db, `SELECT made_at FROM blocks WHERE made_at IS NOT NULL AND id ${IN}`, trashed))
    const values = statement(
      db,
      `SELECT v.id, v.ref_block_id FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id WHERE bp.block_id ${IN}`,
      { raw: true },
    ).all(list(trashed)) as Array<[string, string | null]>
    add(refs, lookup(db, `SELECT target FROM block_links WHERE source_kind = 'value' AND source_id ${IN}`, values.map(v => v[0])))
    for (const [, ref] of values) if (ref !== null) valueRefs.add(ref)
    add(tagNames, lookup(db, `SELECT tag FROM block_tags WHERE block_id ${IN}`, trashed))
  }

  // What a value block mentions counts once for each live holder: a value
  // naming it, or a holder trashed, changes those mentions. A block with a
  // place mentions by its places instead, named below. And a field that
  // holds a node is one of its places (docs/plans/exact-clones.md, revised
  // 2026-11-19): its rows and its values' cells draw by their count.
  add(refs, valueRefs)
  add(places, valueRefs)
  add(
    refs,
    lookup(
      db,
      `SELECT l.target FROM block_links l WHERE l.source_kind = 'block' AND l.kind = 'id' AND l.source_id ${IN} ` +
        'AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.block_id = l.source_id)',
      valueRefs,
    ),
  )

  // A mention counts once for each place of the block that makes it, and
  // none from a code block's text.
  add(
    refs,
    lookup(db, `SELECT target FROM block_links WHERE source_kind = 'block' AND kind = 'id' AND source_id ${IN}`, [
      ...get('place'),
      ...get('kind'),
      ...trashed,
    ]),
  )

  // A stand-in's places are its target's places (`batchPlaceCounts`).
  add(
    places,
    lookup(
      db,
      `SELECT target FROM block_links WHERE source_kind = 'block' AND source_id ${IN} AND sole = 1 AND kind IN ('id', 'ref')`,
      standIns,
    ),
  )

  // A block that took its first place or lost its last: its tags count it, or stop.
  add(tagNames, lookup(db, `SELECT tag FROM block_tags WHERE block_id ${IN}`, get('placed')))

  // A clipping is listed in the References of the row it is under, and of
  // every row holding its PDF, by its `:NOTER_DOCUMENT:` or a link: a quote
  // made, trashed, restored, turned back or given another PDF.
  add(refs, lookup(db, `SELECT parent_id FROM placements WHERE block_id ${IN}`, get('kind')))
  const documents = lookup(db, `SELECT DISTINCT clip_document FROM blocks WHERE id ${IN} AND clip_document IS NOT NULL`, [
    ...get('kind'),
    ...get('placed'),
    ...trashed,
  ])
  add(refs, lookup(db, `SELECT id FROM blocks WHERE clip_document ${IN}`, documents))
  add(refs, lookup(db, `SELECT source_id FROM block_links WHERE kind = 'file' AND source_kind = 'block' AND target ${IN}`, documents))
  // A clipping made, placed, trashed, restored or turned into one: the
  // clippings' list, whose new ids no window has to name them by.
  if (lookup(db, `SELECT id FROM blocks WHERE id ${IN} AND kind = 'quote' AND clip_place IS NOT NULL`, [...get('kind'), ...get('placed'), ...trashed]).length > 0) {
    globals.add('clippings')
  }

  // A definition changed, came or went, or a search its values come from:
  // the definitions are read again, their tags part of them, and the lists
  // whose view sorts, groups or shows by one.
  const definitions = new Set(get('definition'))
  const searchParents = lookup(db, `SELECT parent_id FROM placements WHERE block_id ${IN}`, get('query'))
  add(
    definitions,
    lookup(db, `SELECT id FROM property_definitions WHERE id ${IN}`, [...blocks, ...[...lists].filter(id => id !== ''), ...searchParents]),
  )
  if (definitions.size > 0 || get('tagSchema').size > 0) globals.add('definitions')
  if (definitions.size > 0) {
    add(
      lists,
      lookup(
        db,
        'WITH d(id) AS (SELECT value FROM json_each(?)) SELECT v.block_id FROM block_views v ' +
          'WHERE v.sort_property_id IN (SELECT id FROM d) OR v.group_property_id IN (SELECT id FROM d) OR v.card_picture_property_id IN (SELECT id FROM d) ' +
          'OR EXISTS (SELECT 1 FROM json_each(v.show_fields) f WHERE f.value IN (SELECT id FROM d))',
        definitions,
      ),
    )
  }

  // A tag's fields, lineage, name or task setting, or a tag trashed or
  // restored: its carriers' fields, and the carriers of every tag extending it.
  const tagBlocks = new Set(get('tagBlock'))
  add(tagBlocks, lookup(db, `SELECT block_id FROM placements WHERE parent_id = '${TAGS_BLOCK_ID}' AND block_id ${IN}`, trashed))
  // A definition trashed or restored: its holders' fields, and the tags
  // binding it, whose carriers' fields follow as for a change to them. So
  // do they for a definition whose fill settings changed: whether a
  // carrier's empty field fills as a tag comes (`RowFacts.fills`).
  const trashedDefs = lookup(db, `SELECT id FROM property_definitions WHERE id ${IN}`, trashed)
  add(fields, lookup(db, `SELECT DISTINCT block_id FROM block_properties WHERE property_id ${IN}`, trashedDefs))
  const schemas = new Set([
    ...get('tagSchema'),
    ...lookup(db, `SELECT DISTINCT tag FROM tag_properties WHERE property_id ${IN}`, [...trashedDefs, ...get('fillSetting')]),
  ])
  if (tagBlocks.size > 0 || schemas.size > 0) {
    globals.add('tag-settings')
    const named = lookup(
      db,
      `SELECT p.block_id FROM placements p CROSS JOIN blocks b ON b.id = p.block_id
        WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.content ${IN}`,
      schemas,
    )
    const family = lookup(
      db,
      `WITH RECURSIVE family(id) AS (
         SELECT value FROM json_each(?)
         UNION SELECT e.tag_id FROM tag_extends e JOIN family f ON e.parent_id = f.id
       ) SELECT id FROM family`,
      [...tagBlocks, ...named],
    )
    add(tagNames, schemas)
    add(tagNames, lookup(db, `SELECT content FROM blocks WHERE id ${IN}`, tagBlocks))
    const names = new Set([...schemas, ...lookup(db, `SELECT content FROM blocks WHERE id ${IN}`, family)])
    add(fields, lookup(db, `SELECT DISTINCT block_id FROM block_tags WHERE tag ${IN}`, names))
  }

  // A tag's carriers are counted on its row, its References and its page, and
  // on those of every tag it extends: the tags whose carriers changed name
  // their ancestors, and every one of them its tag block, so a window lands
  // them with no lineage of its own.
  if (tagNames.size > 0) {
    const lineage = lookup(
      db,
      `WITH RECURSIVE up(id) AS (
         SELECT p.block_id FROM placements p CROSS JOIN blocks b ON b.id = p.block_id
          WHERE p.parent_id = '${TAGS_BLOCK_ID}' AND b.content ${IN}
         UNION SELECT e.parent_id FROM tag_extends e JOIN up ON e.tag_id = up.id
       ) SELECT id FROM up`,
      tagNames,
    )
    add(refs, lineage)
    add(tagNames, lookup(db, `SELECT content FROM blocks WHERE id ${IN}`, lineage))
  }

  const daysIn = daysNamed(db, lists, get('dayText'))
  if (daysIn !== null) globals.add('days')

  return {
    blocks: [...blocks],
    lists: [...lists].map(id => (id === '' ? null : id)),
    places: [...places],
    tags: [...get('tags')],
    tagNames: [...tagNames],
    fields: [...fields],
    refs: [...refs],
    queries: [...get('query')],
    // The kept search results name theirs (`services/search-kept.ts`).
    results: [],
    // The semantic index's passes name theirs (`ipc/graph-changed.ts`, `sendMeaning`).
    related: [],
    globals: [...globals],
    ...(daysIn === null ? {} : { daysIn }),
    ...editedNamed(db, get('edited'), blocks),
    ...mainOwn(get),
  }
}

/**
 * Whether a list's view, the `block_views` row `v`, reads its rows' edited
 * time: it sorts by it, or groups by, shows or pictures a field the edited
 * time sets (#1910). The search keeper asks it of a search node's own view.
 */
export const VIEW_READS_EDITED =
  "(v.sort_by = 'edited' OR EXISTS (SELECT 1 FROM property_definitions d WHERE d.set_by = 'edited' AND " +
  '(d.id = v.group_property_id OR d.id = v.card_picture_property_id OR d.id IN (SELECT value FROM json_each(v.show_fields)))))'

/** Each block's edited time, by ids bound as JSON. */
const EDITED_TIMES = 'SELECT j.value, b.updated_at FROM json_each(?) j CROSS JOIN blocks b ON b.id = j.value'

/** The lists holding one of the blocks, bound as JSON, whose view reads the edited time. */
const EDITED_LISTS =
  'SELECT DISTINCT p.parent_id FROM json_each(?) j CROSS JOIN placements p ON p.block_id = j.value ' +
  `CROSS JOIN block_views v ON v.block_id = p.parent_id WHERE ${VIEW_READS_EDITED}`

/**
 * The blocks whose edited time alone moved, with their times now, and the
 * lists whose view reads it (#1910): a block in `blocks` is read whole and
 * brings its time, so it is left out. Two statements, and none for a change
 * set that moved no time alone.
 */
function editedNamed(db: Database, recorded: ReadonlySet<string>, blocks: ReadonlySet<string>): Pick<ChangeSetBody, 'edited' | 'editedLists'> {
  const ids = [...recorded].filter(id => !blocks.has(id))
  if (ids.length === 0) return {}
  const edited = statement(db, EDITED_TIMES, { raw: true }).all(list(ids)) as Array<[string, number]>
  const editedLists = lookup(db, EDITED_LISTS, ids)
  return { ...(edited.length > 0 && { edited }), ...(editedLists.length > 0 && { editedLists }) }
}

/** What the main process alone hears of a change set, taken off before the windows hear the rest: renames, formula rows, definitions and tag blocks (FX4). */
function mainOwn(get: (kind: RawKind) => ReadonlySet<string>): Pick<ChangeSetBody, 'renamed' | 'formulaRows' | 'formulaDefs' | 'formulaTags'> {
  const out: Pick<ChangeSetBody, 'renamed' | 'formulaRows' | 'formulaDefs' | 'formulaTags'> = {}
  if (get('label').size > 0) out.renamed = [...get('label')]
  if (get('formula').size > 0) out.formulaRows = [...get('formula')]
  // A definition's settings: the formulas' keeper reads it again.
  if (get('definition').size > 0) out.formulaDefs = [...get('definition')]
  // A tag's lineage or place: the tag lists it reaches are read again.
  if (get('tagBlock').size > 0) out.formulaTags = [...get('tagBlock')]
  return out
}

/** A change set that names nothing but what `drain` adds to it. */
const EMPTY_BODY: ChangeSetBody = { blocks: [], lists: [], places: [], tags: [], tagNames: [], fields: [], refs: [], queries: [], results: [], related: [], globals: [] }

/**
 * The session's record of what its writes change: installed on the
 * connection that writes the index once the open is done, and on the new
 * one a reload opens.
 */
export class ChangeSets {
  private check: ChangeSetCheck | null = null
  /** Whether the log held rows or tags for the session's steps at the last drain (docs/plans/built-text.md, D9). */
  stepsOwed = false

  constructor(
    private readonly db: Database,
    /** Where the check writes what a change set missed; null for no check. */
    private readonly verifyLog: string | null = null,
  ) {}

  /** Start recording. */
  install(): void {
    const db = this.db
    db.exec(`CREATE TABLE IF NOT EXISTS ${TABLE} (kind TEXT NOT NULL, id TEXT NOT NULL, PRIMARY KEY (kind, id)) WITHOUT ROWID`)
    for (const watch of WATCHED) {
      for (const event of EVENTS) {
        const own = event === 'insert' ? watch.names('new') : event === 'delete' ? watch.names('old') : updateNames(db, watch)
        const names = [...own, ...(watch[event] ?? [])]
        db.exec(
          `CREATE TEMP TRIGGER IF NOT EXISTS ${triggerName(watch.table, event)} ` +
            `AFTER ${event.toUpperCase()} ON main.${quoteIdent(watch.table)} ${event === 'update' ? whenChanged(db, watch.table) : ''} ` +
            `BEGIN ${names.map(record).join(' ')} END`,
        )
      }
    }
    if (this.verifyLog !== null) this.check = new ChangeSetCheck(db, this.verifyLog)
  }

  /** Stop recording; the connection may close after. What wasn't drained goes. */
  uninstall(): void {
    if (!this.db.open) return
    for (const watch of WATCHED) {
      for (const event of EVENTS) this.db.exec(`DROP TRIGGER IF EXISTS temp.${triggerName(watch.table, event)}`)
    }
    this.db.exec(`DROP TABLE IF EXISTS ${TABLE}`)
    this.check = null
  }

  /**
   * What the writes since the last drain changed goes unsaid: a large write
   * rolled back, and every window reads everything again (`sendEverything`).
   * The kept counts settle as at a drain, the record empties, and the check
   * starts again from the tables as they stand.
   */
  dropAll(): void {
    const check = this.check
    this.check = null
    try {
      this.drain()
    } finally {
      this.check = check
    }
    check?.rebase()
  }

  /** What the writes since the last drain changed, and forget it; null when they changed nothing. */
  drain(): ChangeSetBody | null {
    const db = this.db
    if (!db.open) return null
    // The rows a write left to build are built first, in a transaction of
    // their own, so the windows hear the new text with the write
    // (docs/plans/built-text.md, D9): what they write is the call's too.
    this.stepsOwed = drainBuilds(db)
    // The kept counts follow the writes before any window hears of them, so
    // a read on another connection finds them settled (EA8).
    settleCounts(db)
    // And the kept graph, whose change goes out with them (EA14b).
    settleGraph(db)
    // And the Map's pins, the places whose pin changed going out with them
    // (docs/plans/map-section.md, part 2).
    const pins = settlePins(db)
    // And the holders of a value that follows a node whose name settled:
    // what their fields show changed with no row of theirs (EA15b part 2).
    const relabelled = tellLabels(db)
    const rows = statement(db, `SELECT kind, id FROM ${TABLE}`, { raw: true }).all() as Array<[RawKind, string]>
    if (rows.length > 0) statement(db, `DELETE FROM ${TABLE}`).run()
    const raw: RawChanges = new Map()
    for (const [kind, id] of rows) {
      let ids = raw.get(kind)
      if (ids === undefined) raw.set(kind, (ids = new Set()))
      ids.add(id)
    }
    this.check?.compare(raw)
    if (rows.length === 0 && relabelled.length === 0) return pins.size === 0 ? null : { ...EMPTY_BODY, pins: [...pins] }
    const named = rows.length === 0 ? EMPTY_BODY : nameWhatChanged(db, raw)
    const own = new Set(named.fields)
    const followers = relabelled.filter(id => !own.has(id))
    const body = followers.length === 0 ? named : { ...named, fields: [...named.fields, ...followers], followers }
    return pins.size === 0 ? body : { ...body, pins: [...pins] }
  }
}

/**
 * The holders of a value that follows a node in `labels_behind` not yet
 * told, once no typing defers its name: each such node is told once.
 */
function tellLabels(db: Database): string[] {
  const ids = statement(db, 'SELECT id FROM labels_behind WHERE told = 0', { pluck: true }).all() as string[]
  const due = ids.filter(id => deferredLabelsFrom(db, id) === undefined)
  if (due.length === 0) return []
  statement(db, `UPDATE labels_behind SET told = 1 WHERE id ${IN}`).run(JSON.stringify(due))
  return lookup(
    db,
    `SELECT DISTINCT bp.block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE v.ref_block_id ${IN} AND v.value = ''`,
    due,
  )
}
