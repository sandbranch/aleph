// org text -> SQLite.
//
// Port of the Rust `load_into_sqlite`. This is deliberately NOT in
// `packages/org`: it is not a pure parse. After folding the flat block list
// into rows it runs its repair passes that mutate the database, several
// destructively, and it broadcasts tag templates. `packages/org` holds only
// the two pure halves, parse and serialize.
//
// See docs/plans/a1-org-spec/read-path.md for the rule-by-rule specification.

import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { CODE_KIND, DEFAULT_LIBRARY_SETTINGS, TRAIL_KIND, generateKeyBetween, hostTimeZone, newBlockId, yearBlockId, monthBlockId, dayBlockId, dateOfId, normalTagColor, parseCoverLink, parseNodeIcon, readDayHeading, readMonthHeading, readValuesMode, readYearHeading, zonedInstant, present, now as clockNow } from '@aleph/shared'
import { ANCHOR_LABELS, seedIfNeeded } from '../db/seed.js'
import { statement } from '../db/statements.js'
import { recordIndexZone } from '../org-file-state.js'
import {
  extractInlineLinks,
  indexToKey,
  parsePreamble,
  parsePlacementLine,
  resolveDrawerKey,
  buildPropertySlugIndex,
  ANCHOR_IDS,
  DAYS_BLOCK_ID,
  FIELDS_KIND,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
  TEMPLATE_KIND,
  VALUE_HEADING_KIND,
  createdOfId,
  type OrgBlock,
  type OrgTagTask,
} from '@aleph/org'
import { dropSchemaBlocksFromLibrary } from '../services/schema-blocks.js'
import { dropCalendarBlocksFromLibrary, sortCalendar } from '../services/calendar-blocks.js'
import { settleCalendarTags } from '../services/calendar-tags.js'
import { convertDayClonesToLinks, convertSoleLinkWrappers } from './clone-repairs.js'
import { readHeadings } from './repeated-dates.js'
import { settleDateValues } from './date-stamps.js'
import { reconcileAllLibraryFiling, sortLibrary } from '../services/library-filing.js'
import { settleTrashHeld, trashSeed } from '../services/trash-held.js'
import { fillLinks, restLinkTriggers } from '../db/links.js'
import { fillSearchWords } from '../db/search-words.js'
import { fillCounts, restCountTriggers } from '../services/kept-counts.js'
import { restListRowsTriggers } from '../services/list-rows.js'
import { fillPins, restPinTriggers } from '../services/place-pins.js'
import { buildGraph, restGraphTriggers } from '../services/graph-kept.js'
import { restDayRowsTriggers } from '../services/day-rows.js'
import { stripOrgLinks } from '../services/org-links.js'
import { applyLibraryView, readDrawerView, writeViewRow } from '../services/views.js'
import { blockLabel } from '../services/code-blocks.js'
import { namesColumn, normalizeNames } from '../services/names.js'
import { ensureTagColors } from '../services/tag-colors.js'
import { carriedTagsAndAncestors, loadTagExtends, restLineageTriggers, type PendingExtends } from '../services/tag-lineage.js'
import { loadTagChildren, type PendingChildren } from '../services/tag-children.js'
import { reconcileTaskFieldsAtLoad, writeTagTasks } from '../services/tag-tasks.js'
import { restFieldsOwedTriggers, settleStoredSources } from '../services/tag-fields.js'
import { drawerFieldRow, fieldOfKey, groupDrawerValues, readFieldLookups, type FieldLookups } from '../services/drawer-fields.js'
import { positionAfterLast } from '../services/positions.js'
import { noteBuiltKeys, restBuildsOwedTriggers, settleBuiltRows, type BuiltKeys } from '../services/built-rows.js'
import { setTrailQuestionFromOrg } from '../services/trail-question.js'
import { followBehind, seedBehind, type BehindEntry } from '../services/labels-behind.js'
import { quoteIdent } from '../db/sql.js'
import { keepBareValueAsText } from './bare-value-links.js'
import { keepEntryOrder } from './place-order.js'

export interface LoadOptions {
  /**
   * Broadcast a tag's template subtree onto every block carrying that tag.
   *
   * Injected rather than imported. The Rust has the org module reach into the
   * commands module here, which is a circular dependency; passing it in
   * expresses the same call, in the same place, without one. Behaviour is
   * unchanged — it is still invoked once per distinct tag, after the tree
   * loads and before the resurrection pass.
   */
  syncTagTemplate?: (db: Database, tag: string, now: number) => void
  /**
   * The trash file's text (EA4, docs/plans/ea4-trash-from-the-index.md):
   * each entry goes back where it stood, in the trash, and the trash is what
   * the file holds. Without it the trash rows already in the index stay.
   */
  trash?: string
  /**
   * The zone the files' times read in, the workspace's home zone
   * (docs/plans/home-time-zone.md), which the index records. The app's loads
   * name it (`loadFiles`); a test's reads in the Mac's.
   */
  zone?: string
  /** Overridable for tests. Defaults to the wall clock. */
  now?: number
  /**
   * False to leave the kept graph (EA14b) to the first read that needs it:
   * a past version History reads has none.
   */
  graph?: boolean
  /**
   * How full each day is, counted as the load ends (E35). False leaves every
   * day to count at the first read, as for a past version History opens,
   * whose calendar picker nobody opens.
   */
  days?: boolean
  /**
   * The note a rename's catch-up left in the folder (EA15b part 2d,
   * docs/plans/ea15-the-budgets.md, decision 16): each node whose holders'
   * files may still hold a name it had. A label read for a value naming one
   * follows the node when it is one of those names (`followBehind`), a node
   * with no heading takes its name from the note, and each node a stale
   * label was found for is listed as behind in the index built.
   */
  behind?: ReadonlyMap<string, BehindEntry>
}

/**
 * Load an org file and restore the anchors — the sequence the app must always
 * use.
 *
 * The order is load-then-seed, and it is not interchangeable: the fold wipes
 * `placements`, so an anchor the org file does not mention (one deleted in
 * Emacs) loses its placement and disappears from the outline. Seeding afterwards puts it back. Callers should use this rather
 * than calling the two directly.
 */
export function loadWorkspace(db: Database, content: string, opts: LoadOptions = {}): void {
  loadIntoSqlite(db, content, opts)
  seedIfNeeded(db)
}

/**
 * Wipe and rebuild every org-derived table from `content`, and from the
 * trash file's text when given.
 *
 * `graph_node_positions`, `asset_widths` and `cover_positions` deliberately
 * survive, and so does `trash` when no trash file is given. Wiping trash
 * would un-delete every soft-deleted block on each reload, which is the
 * historic pill-resurrection bug.
 */
function loadIntoSqlite(db: Database, content: string, opts: LoadOptions = {}): void {
  const now = opts.now ?? clockNow()
  const zone = opts.zone ?? hostTimeZone()
  const grafted = readHeadings(content, opts.trash, zone, now)
  const blocks = grafted.blocks
  // The trash file's blocks, which keep their place in the trash.
  const held = new Set(grafted.trashed.keys())

  // Foreign keys are off for the whole load: property values and
  // tag_properties reference rows that are inserted later.
  db.pragma('foreign_keys = OFF')

  const searchIndex = tableExists(db, 'search_fts_paused')
  const linksTable = tableExists(db, 'block_links')
  const countsTable = tableExists(db, 'count_changes')
  const graphTable = tableExists(db, 'graph_pending')
  const pinsTable = tableExists(db, 'pin_changes')
  const dayRowsTable = tableExists(db, 'day_rows_pending')
  const listRowsTable = tableExists(db, 'list_rows')
  const fieldsOwedTable = tableExists(db, 'fields_owed')
  const run = db.transaction(() => {
    // The full-text indexes are filled once, after the load (V31, S5): their
    // triggers rest until then. Inside the transaction, so a failed load
    // leaves them on.
    if (searchIndex) db.prepare('INSERT OR IGNORE INTO search_fts_paused (id) VALUES (1)').run()
    // The links table is filled once the tree is in, its triggers gone till
    // then (`restLinkTriggers`, EA5); a failed load puts them back with the
    // rest of the transaction.
    const linkTriggersBack = linksTable ? restLinkTriggers(db) : null
    // The kept counts are made once the passes are done, their log's
    // triggers gone till then (EA8).
    const countTriggersBack = countsTable ? restCountTriggers(db) : null
    // And the Map's pins (docs/plans/map-section.md, part 2).
    const pinTriggersBack = pinsTable ? restPinTriggers(db) : null
    // The kept graph is built once the passes are done, its log's triggers
    // gone till then (EA14b).
    const graphTriggersBack = graphTable ? restGraphTriggers(db) : null
    // The days' counts are made at the first read after it, their log's
    // triggers gone till then (v27).
    const dayRowsBack = dayRowsTable ? restDayRowsTriggers(db) : null
    // Each list's rows are counted once the passes are done, their triggers
    // gone till then (EA15b part 5b).
    const listRowsBack = listRowsTable ? restListRowsTriggers(db) : null
    // The passes settle every field's row, so the log of rows to settle at
    // an open ends empty, its triggers gone till then (EA15b part 6).
    const fieldsOwedBack = fieldsOwedTable ? restFieldsOwedTriggers(db) : null
    const buildsOwedBack = restBuildsOwedTriggers(db) // And the log of texts to build, which ends holding every tag with a formula (D9).
    // The tags' kept lineage is filled once the tree is in, before the
    // passes that read it; their writes keep it through its triggers, gone
    // till then (migration v52).
    const lineageBack = restLineageTriggers(db)

    // The trash is the trash file's, seeded first, so every pass below sees
    // its blocks trashed. Oldest first: two that went in the same minute,
    // which the file can't tell apart, list in the file's order.
    if (opts.trash !== undefined) {
      db.prepare('DELETE FROM trash').run()
      const seed = trashSeed(db, grafted)
      for (const [id, at] of [...grafted.trashed].reverse()) seed(id, at)
    }

    // Snapshot BEFORE the trash table is touched. The resurrection pass reads
    // this to decide whether a referenced-but-missing block gets a Library
    // placement; without the snapshot, resurrecting a pill would un-delete
    // the block it points at.
    const trashedSet = new Set(
      (db.prepare('SELECT block_id FROM trash').all() as Array<{ block_id: string }>).map(
        r => r.block_id,
      ),
    )

    for (const table of [
      'block_tags',
      'block_property_values',
      'block_properties',
      'block_hidden_fields',
      'block_template_declines',
      'block_views',
      'tag_properties',
      'property_definitions',
      'block_search_queries',
      'block_trails',
      'tag_colors',
      'tag_extends',
      'tag_tasks',
      'tag_clippings',
      'tag_children',
      'tag_text_formulas', 'built_rows', 'builds_owed',
      'placements',
      'blocks',
      'org_preamble',
      ...(linksTable ? ['block_links', 'file_nodes'] : []),
    ]) {
      statement(db, `DELETE FROM ${quoteIdent(table)}`).run()
    }
    // The lines before the first heading, which belong to no block. The
    // writer puts them back first.
    const preamble = parsePreamble(content)
    if (preamble !== '') db.prepare('INSERT INTO org_preamble (id, text) VALUES (1, ?)').run(preamble)
    // The zone the times read in, which every render writes them in.
    recordIndexZone(db, zone)

    // Pre-create the anchors so foreign keys from property definitions and
    // tag_properties resolve — those load before the main tree.
    //
    // Seed each one with the :CREATED: the org file actually carries. The main
    // loop upserts anchors with a conflict clause whose SET list omits
    // created_at, so whatever is written here is final — and using the load
    // clock meant every anchor's timestamp was rewritten on every launch,
    // dirtying the source of truth with no user edit.
    const parsedAnchorCreated = new Map<string, number>()
    for (const b of blocks) {
      if (b.id !== null && b.createdAt !== null && (ANCHOR_IDS).includes(b.id)) {
        parsedAnchorCreated.set(b.id, b.createdAt)
      }
    }
    // An anchor the file doesn't hold (one deleted in Emacs) has no
    // timestamp to recover. Falling back to the
    // clock would restamp it on every launch, which is the same churn this
    // whole change removes, just narrowed to one block. Inherit Root's
    // instead: the workspace's own creation moment is both meaningful and
    // deterministic. `now` applies only to a genuinely new workspace, where
    // there is no Root either.
    const anchorFallback = parsedAnchorCreated.get(ROOT_BLOCK_ID) ?? now
    // Created with its label, which only matters for an anchor the file does
    // not carry. One that IS in the file has its content overwritten by the
    // main tree pass below, so whatever the user's file says still wins.
    const insertAnchor = db.prepare(
      'INSERT OR IGNORE INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)',
    )
    for (const id of ANCHOR_IDS) {
      insertAnchor.run(id, ANCHOR_LABELS[id] ?? '', parsedAnchorCreated.get(id) ?? anchorFallback, now)
    }

    const definitions = readDefinitions(blocks, now)
    writeDefinitions(db, definitions, now)
    writeBindings(db, readBindings(blocks, held), now)

    const pendingExtends: PendingExtends[] = []
    const pendingTagTasks: TreeLookups['pendingTagTasks'] = []
    const pendingChildren: PendingChildren[] = []
    const pendingBuilt: TreeLookups['pendingBuilt'] = new Map()
    writeTree(db, readTree(blocks, definitionIds(definitions), now, zone), now, {
      ...readFieldLookups(db),
      pendingExtends,
      pendingTagTasks,
      pendingChildren,
      pendingBuilt,
    })
    writeTagFieldSettings(db, definitions)
    if (opts.trash !== undefined) keepEntryOrder(db, grafted.places) // A node in the Trash, its places in its entry's order (#1841).
    // A label a rename's catch-up left behind in a holder's file follows its
    // node (EA15b part 2d), before the passes read the values.
    const stale = opts.behind === undefined ? [] : followBehind(db, opts.behind, now)
    // The links, in one statement each, before the passes that read them
    // (the clone repairs, the Library's filing); their writes keep the table
    // through the triggers, back from here.
    if (linkTriggersBack !== null) {
      fillLinks(db)
      linkTriggersBack()
    }

    // The rows the trash's entries hold are the trash's, for the passes to
    // read as a session does (EA4).
    settleTrashHeld(db)
    lineageBack()
    runRepairPasses(db, now, { trashedSet, held, bareNamed: new Set(blocks.flatMap(b => b.bareValueIds ?? [])) }, opts, { pendingExtends, pendingTagTasks, pendingChildren, pendingBuilt })
    // The index knows which nodes' holders its files are behind on.
    if (opts.behind !== undefined) seedBehind(db, opts.behind, stale)
    // The Library's view is no file's (EA12c): a load gives it the default,
    // and the open the one the folder's settings hold.
    applyLibraryView(db, DEFAULT_LIBRARY_SETTINGS, now)
    if (countTriggersBack !== null) {
      fillCounts(db)
      countTriggersBack()
    }
    if (pinTriggersBack !== null) {
      fillPins(db)
      pinTriggersBack()
    }
    if (graphTriggersBack !== null) {
      if (opts.graph === false) db.prepare("INSERT OR IGNORE INTO graph_pending (kind, id) VALUES ('all', '')").run()
      else buildGraph(db)
      graphTriggersBack()
    }
    dayRowsBack?.(opts.days !== false)
    listRowsBack?.()
    fieldsOwedBack?.()
    buildsOwedBack()
    if (searchIndex) db.prepare('DELETE FROM search_fts_paused').run()
  })

  run()

  // The full-text index's triggers rest through the load, so it is filled
  // once, here, from every row (S5).
  if (tableExists(db, 'search_words')) fillSearchWords(db)

  db.pragma('foreign_keys = ON')
}

function tableExists(db: Database, name: string): boolean {
  const row = db
    .prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE type='table' AND name = ?")
    .get(name) as { n: number }
  return row.n > 0
}

// ---------------------------------------------------------------------------
// The three walks, each read whole before it writes (EA11)
// ---------------------------------------------------------------------------
//
// Each walk reads the parsed headings into what it would write, touching no
// table, then writes it. A load writes everything it read. A reload by
// heading (./reload.ts) reads the text before and after an edit, compares
// the two, and writes what differs through the same writers, so the two
// can't read a heading differently.

// ---------------------------------------------------------------------------
// Pass 1 — property definitions, from the Properties anchor's direct children
// ---------------------------------------------------------------------------

/** A definition heading, with the id and the place pass 1 gives it. */
export interface DefinitionHeading {
  heading: OrgBlock
  /**
   * The heading's id, or a fresh one. Pass 3 adopts exactly this id, keyed
   * by the heading object, rather than re-deriving it: a definition with no
   * `:ID:` would otherwise get a second one, leaving its options parented to
   * a block that does not exist.
   */
  id: string
  /** Its place among the definitions, in file order: the position a load gives it is this index's key. */
  slot: number
}

/** The definitions: the Properties anchor's direct children. */
export function readDefinitions(blocks: readonly OrgBlock[], now: number): DefinitionHeading[] {
  const out: DefinitionHeading[] = []
  let propertiesLevel: number | null = null
  // Counts across the WHOLE file, and is not reset by a second Properties
  // section — matching the original.
  let positionCounter = 0

  for (const block of blocks) {
    const opensSection = block.id === PROPERTIES_BLOCK_ID

    if (opensSection) {
      propertiesLevel = block.level
      continue
    }
    if (propertiesLevel === null) continue
    if (block.level <= propertiesLevel) {
      propertiesLevel = null
      continue
    }
    // Deeper descendants are skipped but do NOT close the section.
    if (block.level !== propertiesLevel + 1) continue

    out.push({ heading: block, id: block.id ?? newBlockId(block.createdAt ?? now), slot: positionCounter })
    positionCounter += 1
  }
  return out
}

/** Definition heading -> the id pass 1 gave it, for the tree walk. */
export function definitionIds(definitions: readonly DefinitionHeading[]): Map<OrgBlock, string> {
  return new Map(definitions.map(d => [d.heading, d.id]))
}

/** Write each definition: its block, its place under the anchor, and its row. */
export function writeDefinitions(db: Database, definitions: readonly DefinitionHeading[], now: number, scope: TreeScope = EVERYTHING): void {
  const insertBlock = statement(
    db,
    'INSERT INTO blocks (id, content, type, note, role, icon, cover, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET content = excluded.content, note = excluded.note, role = excluded.role, icon = excluded.icon, cover = excluded.cover, updated_at = excluded.updated_at',
  )
  const insertPlacement = statement(db, 'INSERT OR IGNORE INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)')
  const insertDef = statement(
    db,
    'INSERT OR REPLACE INTO property_definitions ' +
      '(id, type, multi, values_mode, suggest_saved, default_value, set_by, inverse_name, part_of, from_parent, date_show, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
  )

  for (const { heading: block, id: defId, slot } of definitions) {
    const own = scope.own(defId)
    const createdAt = block.createdAt ?? now
    const updatedAt = block.updatedAt ?? createdAt
    // What Aleph uses it for (CLAUDE.md, rule 12), and a look written by hand, kept for the file alone.
    if (own) insertBlock.run(defId, block.content, block.note, block.role, parseNodeIcon(block.icon), parseCoverLink(block.cover), createdAt, updatedAt)
    const position = scope.place(PROPERTIES_BLOCK_ID, slot)
    if (position !== null) insertPlacement.run(scope.placementId(defId, PROPERTIES_BLOCK_ID), defId, PROPERTIES_BLOCK_ID, position, now)
    if (!own) continue
    // Absent :TYPE: means Free; absent :MULTI: means TRUE. Note the asymmetry:
    // a present :MULTI: is true only for the literal string "true". A type
    // this build doesn't know (a typo in Emacs) is kept as written, and the
    // app treats it as Free's capabilities do.
    const ptype = block.propType ?? 'free'
    const setBy = block.propSetBy
    const multi = block.propMulti ?? true
    // Absent :VALUES: means freeform and absent :SUGGEST: means true — the
    // pair that reproduces what every property did before the flags existed.
    // An unknown :VALUES: reads as freeform: the safe direction is the one
    // that accepts what the user types.
    const valuesMode = readValuesMode(block.propValuesMode)
    const suggestSaved = block.propSuggest ?? true
    // Its default (FD4), as the drawer holds it.
    insertDef.run(defId, ptype, multi ? 1 : 0, valuesMode, suggestSaved ? 1 : 0, block.propDefault, setBy, block.propInverse, block.propPartOf ? 1 : 0, block.propFromParent ? 1 : 0, block.propDateShow, createdAt, updatedAt)
  }
}

// ---------------------------------------------------------------------------
// Pass 2 — tag -> property bindings, in four accepted encodings
// ---------------------------------------------------------------------------

/** The tags' bindings, by the tag's name, in each tag's order. */
export interface TagBindings {
  bindings: Array<{ tag: string; propertyId: string; position: number }>
  /** A tag's `:REQUIRED:` entries, each a field's drawer key. */
  required: Array<[string, string]>
}

export function readBindings(blocks: readonly OrgBlock[], trashed: ReadonlySet<string>): TagBindings {
  const read: TagBindings = { bindings: [], required: [] }
  let tagsLevel: number | null = null
  let currentTag: string | null = null
  let position = 0
  // Whether the walk is inside a tag's `:KIND: fields` container.
  let inFields = false

  for (const block of blocks) {
    const opensSection = block.id === TAGS_BLOCK_ID

    if (opensSection) {
      tagsLevel = block.level
      currentTag = null
      continue
    }
    if (tagsLevel === null) continue
    if (block.level <= tagsLevel) {
      tagsLevel = null
      currentTag = null
      continue
    }

    if (block.level === tagsLevel + 1) {
      // Tag blocks: content is already tag-stripped by the parser. A tag in
      // the trash binds nothing (EA4): deleting it took its bindings.
      currentTag = block.id !== null && trashed.has(block.id) ? null : block.content
      position = 0
      inFields = false
      continue
    }

    // A tag's containers: its bindings are the sole links in its Fields.
    if (block.level === tagsLevel + 2 && currentTag !== null) {
      if (block.kind === FIELDS_KIND) {
        inFields = true
        position = 0
        // `:REQUIRED:` rides on the container: the flag is per-(tag,
        // property), and the binding row below has no drawer to carry it.
        for (const id of block.requiredIds) read.required.push([currentTag, id])
        continue
      }
      inFields = false
      continue
    }

    // A binding: a sole link inside the tag's Fields container. One to a
    // definition in the trash binds nothing, as the writer leaves it out.
    if (inFields && block.level === tagsLevel + 3 && currentTag !== null) {
      const sole = parsePlacementLine(block.content)
      if (sole !== null && !trashed.has(sole.uuid)) {
        read.bindings.push({ tag: currentTag, propertyId: sole.uuid, position })
        position += 1
      }
    }
    // Deeper levels are ignored.
  }
  return read
}

/** Write the bindings, of the tags `only` names when given (a reload's). */
export function writeBindings(db: Database, read: TagBindings, now: number, only?: ReadonlySet<string>): void {
  const insertTagProp = statement(db, 'INSERT OR IGNORE INTO tag_properties (tag, property_id, position, created_at) VALUES (?, ?, ?, ?)')
  for (const b of read.bindings) {
    if (only === undefined || only.has(b.tag)) insertTagProp.run(b.tag, b.propertyId, b.position, now)
  }

  // Applied after the walk: the rows have to exist before they can be
  // flagged, and a `:REQUIRED:` entry naming a binding the tag does not hold
  // is simply dropped by the WHERE clause. An entry is a field's drawer key.
  const defs = statement(
    db,
    'SELECT pd.id AS id, b.content AS name FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id ' +
      'WHERE pd.id NOT IN (SELECT block_id FROM trash)',
  ).all() as Array<{ id: string; name: string }>
  const defIds = new Set(defs.map(d => d.id))
  const slugToIds = buildPropertySlugIndex(defs)
  const setRequired = statement(db, 'UPDATE tag_properties SET required = 1 WHERE tag = ? AND property_id = ?')
  for (const [tag, entry] of read.required) {
    if (only !== undefined && !only.has(tag)) continue
    const id = resolveDrawerKey(entry, defIds, slugToIds)
    if (id !== null) setRequired.run(tag, id)
  }
}

// ---------------------------------------------------------------------------
// Pass 3 — the block tree
// ---------------------------------------------------------------------------

export interface TreeLookups extends FieldLookups {
  /**
   * Filled by the tree pass: each tag heading's `:EXTENDS:` names, in file
   * order, for the repair passes to resolve once every tag is in.
   */
  pendingExtends: PendingExtends[]
  /** Filled by the tree pass: each tag heading's task keys, as read (T9). */
  pendingTagTasks: Array<{ tagId: string; task: OrgTagTask }>
  /** Each tag block's `:CHILDREN:`, resolved once every tag is loaded. */
  pendingChildren: PendingChildren[]
  /** Each other heading's built-text keys, as read (docs/plans/built-text.md, D5), settled once its tags are in (D6). */
  pendingBuilt: Map<string, BuiltKeys>
}

/** A heading of the tree pass, as it will be written. */
export interface TreeBlock {
  kind: 'block'
  /** The heading's id, or a fresh one: a heading with none, or a copy of one already read. */
  id: string
  minted: boolean
  heading: OrgBlock
  /** Null at the top level. */
  parentId: string | null
  /**
   * Its place among its parent's children, in file order; null at the top
   * level, and for a value's heading, which has none. The position a load
   * gives it is this index's key.
   */
  slot: number | null
  /** A value's heading (FD5): the value's block, with no place in the outline. */
  valueHeading: boolean
  /** Its own date when it is a year, month or day of the calendar. */
  ownDate: number | null
  /** The date of the calendar block above it, for a row the file gives no :CREATED:. */
  dateAbove: number | null
}

/** A placement line: another block's place under the heading above. */
interface TreeLink {
  kind: 'link'
  target: string
  parentId: string
  slot: number
  reference: boolean
}

export type TreeStep = TreeBlock | TreeLink

/** Every heading of the tree pass, in file order, as it will be written. */
export function readTree(blocks: readonly OrgBlock[], definitionIdOf: ReadonlyMap<OrgBlock, string>, now: number, zone: string): TreeStep[] {
  const steps: TreeStep[] = []
  const parentStack: Array<[number, string]> = []
  const siblingIndex = new Map<string, number>()
  let skipChildrenLevel: number | null = null
  let tagsSubtreeLevel: number | null = null
  // The level of the Properties heading, while the walk is inside its subtree.
  // Pass 1 owns the DEFINITIONS; everything below them is ordinary content —
  // a definition's children are its options (`src/lib/property-options.ts`),
  // and an option can be a tagged block, a search block or a clone link, all
  // of which only this pass knows how to load.
  let propertiesSubtreeLevel: number | null = null

  const nextSlot = (parentId: string): number => {
    const idx = siblingIndex.get(parentId) ?? 0
    siblingIndex.set(parentId, idx + 1)
    return idx
  }

  // Every row keeps its :ID: (docs/plans/row-ids-and-times.md), so a second
  // heading with an ID already loaded is a copy made outside Aleph, a subtree
  // copied in Emacs: a block of its own, with a fresh ID. Read as a second
  // place of the first, its text used to overwrite the first's.
  const seenIds = new Set<string>()

  // The calendar's dates, for a row the file gives no :CREATED:: the day
  // above it, at midnight in the home zone, as the drawer will write it
  // (docs/plans/home-time-zone.md). A year is its first day, a month its first.
  const calendarYears = new Set<string>()
  const calendarMonths = new Set<string>()
  const calendarDate = new Map<string, number>()
  // Each level's date is its own heading's (docs/plans/datetree-names.md).
  const calendarDateOf = (blockId: string, parentId: string | null, content: string): number | null => {
    if (parentId === DAYS_BLOCK_ID) {
      const y = readYearHeading(content)
      if (y !== null) {
        calendarYears.add(blockId)
        calendarDate.set(blockId, zonedInstant(y, 1, 1, 0, 0, zone))
      }
    } else if (parentId !== null && calendarYears.has(parentId)) {
      const month = readMonthHeading(content)
      if (month !== null) {
        calendarMonths.add(blockId)
        calendarDate.set(blockId, zonedInstant(month.y, month.m, 1, 0, 0, zone))
      }
    } else if (parentId !== null && calendarMonths.has(parentId)) {
      const day = readDayHeading(content)
      if (day !== null) calendarDate.set(blockId, zonedInstant(day.y, day.m, day.d, 0, 0, zone))
    }
    return calendarDate.get(blockId) ?? null
  }
  /** A calendar heading's id from its date, as `findOrCreateCalendarChild` makes it; null for any other heading. */
  const datedId = (parentId: string | null, content: string): string | null => {
    if (parentId === DAYS_BLOCK_ID) {
      const y = readYearHeading(content)
      return y === null ? null : yearBlockId(y)
    }
    if (parentId !== null && calendarYears.has(parentId)) {
      const month = readMonthHeading(content)
      return month === null ? null : monthBlockId(month.y, month.m)
    }
    if (parentId !== null && calendarMonths.has(parentId)) {
      const day = readDayHeading(content)
      return day === null ? null : dayBlockId(day.y, day.m, day.d)
    }
    return null
  }
  const dateAboveStack = (): number | null => {
    for (let i = parentStack.length - 1; i >= 0; i--) {
      const date = calendarDate.get(present(parentStack[i])[1])
      if (date !== undefined) return date
    }
    return null
  }

  for (const [index, block] of blocks.entries()) {
    if (skipChildrenLevel !== null) {
      if (block.level <= skipChildrenLevel) skipChildrenLevel = null
      else continue
    }
    if (tagsSubtreeLevel !== null && block.level <= tagsSubtreeLevel) {
      tagsSubtreeLevel = null
    }
    if (propertiesSubtreeLevel !== null && block.level <= propertiesSubtreeLevel) {
      propertiesSubtreeLevel = null
    }

    // A definition heading: pass 1 already inserted the block, its placement
    // under the anchor and its :TYPE: / :MULTI:. Re-inserting here would give
    // it a second placement and make the serializer treat it as a clone. It
    // still goes on the parent stack, so its options find their parent.
    if (propertiesSubtreeLevel !== null && block.level === propertiesSubtreeLevel + 1) {
      const defId = definitionIdOf.get(block)
      while (parentStack.length > 0 && present(parentStack[parentStack.length - 1])[0] >= block.level) {
        parentStack.pop()
      }
      // Pass 1 walks the same headings with the same guards, so a miss is not
      // reachable; skipping the subtree is the safe reading of it either way.
      if (defId === undefined) {
        skipChildrenLevel = block.level
        continue
      }
      parentStack.push([block.level, defId])
      continue
    }

    const isPropertiesAnchor = block.id === PROPERTIES_BLOCK_ID
    if (block.id === TAGS_BLOCK_ID) tagsSubtreeLevel = block.level

    while (parentStack.length > 0 && present(parentStack[parentStack.length - 1])[0] >= block.level) {
      parentStack.pop()
    }
    const parentId: string | null =
      block.level === 1 ? null : (parentStack[parentStack.length - 1]?.[1] ?? null)

    // A heading with no drawer whose whole content is a sole link is a
    // PLACEMENT of an existing block, not a block of its own. `ref:` persists
    // is_reference across reloads; without it the categorization-vs-reference
    // distinction collapses on the next load. One with a note under it is a
    // block holding that note (O6): a placement has nowhere to keep it. So
    // is a task (O8): the keyword is the block's, and so is a planning line.
    //
    // And so is one with headings under it, which only a hand edit makes
    // (Emacs; Aleph never writes one): a wrapper holding the link, with the
    // children under it. As a placement it had no place for them, and they
    // moved up to its parent. The writer gives it a drawer, like any wrapper.
    // Not inside Tags, where a Fields binding is a link and nothing else.
    const hasChildren = (blocks[index + 1]?.level ?? 0) > block.level
    const wrapsChildren = hasChildren && tagsSubtreeLevel === null
    if (block.id === null && block.note === '' && block.task === null && block.planning === null && !wrapsChildren) {
      const sole = parsePlacementLine(block.content)
      if (sole !== null) {
        if (parentId !== null) {
          steps.push({ kind: 'link', target: sole.uuid, parentId, slot: nextSlot(parentId), reference: sole.isReference })
        }
        // Not pushed onto the parent stack: a clone link has no children.
        // At level 1 there is no parent, so the heading produces nothing.
        continue
      }
    }

    // A heading with no :ID: (typed in Emacs) gets a fresh one, which the
    // next save writes, holding its `:CREATED:`, or the load's clock, which
    // dates it where nothing else does (EA12c).
    const minted = block.id === null || seenIds.has(block.id)
    // A year takes its date's id, which no file need keep (EA12c), and a
    // month and a day theirs, as Aleph makes them (EA13).
    const dated = minted ? datedId(parentId, block.content) : null
    const blockId = dated !== null && !seenIds.has(dated) ? dated : minted ? newBlockId(block.createdAt ?? now) : present(block.id)
    seenIds.add(blockId)
    // A month's or a day's id holds its midnight wherever its heading
    // stands, as the drawer leaves it out (EA13).
    const idDate = dateOfId(blockId)
    const ownDate = calendarDateOf(blockId, parentId, block.content) ?? (idDate === null ? null : zonedInstant(idDate.y, idDate.m, idDate.d ?? 1, 0, 0, zone))

    // A value's heading (FD5, docs/plans/fields.md): the value's block, named
    // by its holder's drawer line, with no place in the outline; its
    // children are its own. The kind is the file's alone.
    const valueHeading = block.kind === VALUE_HEADING_KIND && parentId !== null
    steps.push({
      kind: 'block',
      id: blockId,
      minted,
      heading: block,
      parentId,
      slot: parentId !== null && !valueHeading ? nextSlot(parentId) : null,
      valueHeading,
      ownDate,
      dateAbove: dateAboveStack(),
    })

    parentStack.push([block.level, blockId])

    // The Properties anchor's direct children are owned by pass 1; the walk
    // enters the subtree anyway to pick up the options below them.
    if (isPropertiesAnchor) propertiesSubtreeLevel = block.level
  }
  return steps
}

/**
 * Which of a tree's rows a write makes: a heading's own rows (its block,
 * query, trail, tags, a tag's settings, its fields, hidden fields and view)
 * and the places under a parent. A load writes all of them.
 */
export interface TreeScope {
  own(id: string): boolean
  /** The position of the `slot`th place under a parent, or null to leave it as it is. */
  place(parentId: string, slot: number): string | null
  /** The id a place takes: a load mints one, a reload keeps the one it had (LR1). */
  placementId(blockId: string, parentId: string): string
}

const EVERYTHING: TreeScope = { own: () => true, place: (_parent, slot) => indexToKey(slot), placementId: () => randomUUID() }

const ANCHOR_SET: ReadonlySet<string> = new Set(ANCHOR_IDS)

/**
 * Each definition's heading and part-of switch per tag (`:INVERSE_FOR:`,
 * `:PART_OF_FOR:`, docs/plans/inverse-by-tag.md), a row per tag that differs
 * from the field's own, the tag by its name, as the drawer and `tag_properties`
 * name it: a name no tag holds is kept, as the file keeps it. Rewrites the
 * rows of the definitions the pass owns.
 */
export function writeTagFieldSettings(db: Database, definitions: readonly DefinitionHeading[], scope: TreeScope = EVERYTHING): void {
  const drop = statement(db, 'DELETE FROM tag_field_settings WHERE property_id = ?')
  const put = statement(
    db,
    'INSERT INTO tag_field_settings (property_id, tag, inverse_name, part_of, position) VALUES (?, ?, ?, ?, ?) ' +
      'ON CONFLICT (property_id, tag) DO UPDATE SET inverse_name = coalesce(excluded.inverse_name, inverse_name), part_of = coalesce(excluded.part_of, part_of)',
  )
  for (const { heading, id } of definitions) {
    if (!scope.own(id)) continue
    drop.run(id)
    let position = 0
    for (const { tag, name } of heading.propInverseFor) put.run(id, tag, name, null, position++)
    for (const { tag, partOf } of heading.propPartOfFor) put.run(id, tag, null, partOf ? 1 : 0, position++)
  }
  // A field gone: a reload runs with the foreign keys off, which cascade nothing.
  statement(db, 'DELETE FROM tag_field_settings WHERE property_id NOT IN (SELECT id FROM property_definitions)').run()
}

function writeTree(db: Database, steps: readonly TreeStep[], now: number, lookups: TreeLookups, scope: TreeScope = EVERYTHING): void {
  const writes = writeTreeSteps(db, steps, now, lookups, scope)
  while (writes.next().done !== true);
}

/**
 * `writeTree` as steps (EA15b part 4, docs/plans/ea15-the-budgets.md): it
 * yields each step of the tree it wrote something for, after its rows are
 * in, so a reload of many headings can pause between two. A step that wrote
 * nothing yields nothing. `writeTree` drives it to its end.
 */
export function* writeTreeSteps(
  db: Database,
  steps: readonly TreeStep[],
  now: number,
  lookups: TreeLookups,
  scope: TreeScope = EVERYTHING,
): Generator<TreeStep, void, void> {
  const insertBlock = statement(
    db,
    'INSERT INTO blocks (id, content, type, kind, template_tag, template_source_id, note, task_state, closed_at, planning, last_repeat, code_header, clip_place, clip_document, aliases, origin, changed_by, made_at, geo, radius, place_quiet, role, icon, cover, created_at, updated_at) ' +
      'VALUES (?, ?, NULL, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ' +
      'ON CONFLICT(id) DO UPDATE SET ' +
      'content = excluded.content, type = excluded.type, kind = excluded.kind, ' +
      'template_tag = excluded.template_tag, template_source_id = excluded.template_source_id, ' +
      'note = excluded.note, task_state = excluded.task_state, closed_at = excluded.closed_at, ' +
      'planning = excluded.planning, last_repeat = excluded.last_repeat, code_header = excluded.code_header, clip_place = excluded.clip_place, clip_document = excluded.clip_document, aliases = excluded.aliases, ' +
      'origin = excluded.origin, changed_by = excluded.changed_by, made_at = excluded.made_at, geo = excluded.geo, radius = excluded.radius, ' +
      'place_quiet = excluded.place_quiet, role = excluded.role, icon = excluded.icon, cover = excluded.cover, updated_at = excluded.updated_at',
  )
  const anchorCreated = statement(db, 'SELECT created_at FROM blocks WHERE id = ?', { pluck: true })
  const insertSearchQuery = statement(db, 'INSERT OR REPLACE INTO block_search_queries (block_id, query_json, updated_at) VALUES (?, ?, ?)')
  const insertTag = statement(db, 'INSERT OR REPLACE INTO block_tags (block_id, tag, created_at) VALUES (?, ?, ?)')
  const insertPlacement = statement(db, 'INSERT OR REPLACE INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)')
  const insertClonePlacement = statement(
    db,
    'INSERT OR REPLACE INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)',
  )
  const insertTagColor = statement(db, 'INSERT OR REPLACE INTO tag_colors (tag_id, color) VALUES (?, ?)')
  const insertTagClippings = statement(db, 'INSERT OR IGNORE INTO tag_clippings (tag_id) VALUES (?)')
  const insertTagTextFormula = statement(db, 'INSERT OR IGNORE INTO tag_text_formulas (tag_id) VALUES (?)')
  const insertProp = statement(
    db,
    'INSERT OR IGNORE INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
  )
  const findField = statement(db, 'SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?')
  const findLoose = statement(db, 'SELECT id FROM block_properties WHERE block_id = ? AND key = ? AND property_id IS NULL')
  const insertHidden = statement(db, 'INSERT OR IGNORE INTO block_hidden_fields (block_id, property_id, created_at) VALUES (?, ?, ?)')
  // A Template row taken out of a block, named only while the row is in the
  // index (docs/plans/template-rows-you-delete.md).
  const insertDeclined = statement(
    db,
    'INSERT OR IGNORE INTO block_template_declines (block_id, source_id, created_at) ' +
      'SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)',
  )
  const insertValueBlock = statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
  const insertValue = statement(
    db,
    'INSERT OR IGNORE INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) ' +
      'VALUES (?, ?, ?, ?, ?, ?, ?)',
  )

  const declined: Array<[block: string, source: string]> = []
  for (const step of steps) {
    if (step.kind === 'link') {
      const position = scope.place(step.parentId, step.slot)
      if (position !== null) {
        insertClonePlacement.run(scope.placementId(step.target, step.parentId), step.target, step.parentId, position, now, step.reference ? 1 : 0)
        yield step
      }
      continue
    }
    const { id: blockId, heading: block, parentId } = step
    const own = scope.own(blockId)
    // An anchor the file dates nowhere, as the Calendar and the Library are
    // (EA12c), keeps the time it holds: the workspace's creation.
    // A year's, a month's or a day's times are its date's (docs/plans/leaner-files.md): the files write none, and a
    // load leaves aside any an older file wrote, so files with and without them load alike.
    const blockCreatedAt =
      step.ownDate ?? block.createdAt ?? step.dateAbove ?? (ANCHOR_SET.has(blockId) ? (anchorCreated.get(blockId) as number | undefined) : undefined) ?? now
    const blockUpdatedAt = step.ownDate ?? block.updatedAt ?? blockCreatedAt
    // A value's heading keeps the kind its own drawer held (a formula value, FX4): `value` is the file's marker alone.
    const kind = step.valueHeading ? (block.valueKind ?? null) : block.kind

    if (own) {
      insertBlock.run(
        blockId,
        block.content,
        kind,
        block.templateTag,
        block.templateSourceId,
        block.note,
        block.task,
        // A done time belongs to a done task (O8b): one left on anything else
        // (Emacs unticked it and kept the line, say) is not kept.
        block.task === 'done' ? block.closedAt : null,
        block.planning,
        block.lastRepeat,
        // A code block's header (C3); the parser reads one under no other kind.
        block.codeHeader,
        // A clipping's place (MD2); the parser reads one under no other kind.
        block.clipPlace,
        // The PDF it came from, or the document the heading names (MD2b).
        block.clipDocument,
        // Its other names (docs/plans/other-names.md). A tag's name is schema
        // and a calendar block's its date: theirs are dropped, and the next
        // save leaves them out.
        parentId === TAGS_BLOCK_ID || step.ownDate !== null
          ? null
          : namesColumn(normalizeNames(block.aliases, blockLabel(block.content, kind))),
        // Where it came from, and the app that changed it last (docs/plans/mcp-and-api.md).
        block.origin,
        block.changedBy,
        // Where it was made, and a place's own lines (docs/plans/where-made.md).
        madeAtId(block.madeAt),
        block.geo,
        block.radius === null || !Number.isFinite(Number(block.radius)) ? null : Math.round(Number(block.radius)),
        block.quiet ? 1 : null,
        // What Aleph uses it for (CLAUDE.md, rule 12), as written; its icon and cover (docs/plans/page-icons-and-covers.md).
        block.role, parseNodeIcon(block.icon), parseCoverLink(block.cover),
        blockCreatedAt,
        blockUpdatedAt,
      )

      if (kind === 'search' && block.queryJson !== null) insertSearchQuery.run(blockId, block.queryJson, now)
      // A trail's question (TQ3), from its drawer.
      if (kind === TRAIL_KIND) setTrailQuestionFromOrg(db, blockId, block.trailFrom, block.trailTo, now)

      for (const tag of block.tags) insertTag.run(blockId, tag, now)
    }

    const position = step.slot !== null && parentId !== null ? scope.place(parentId, step.slot) : null
    if (position !== null) insertPlacement.run(scope.placementId(blockId, present(parentId)), blockId, present(parentId), position, now)
    if (!own) {
      if (position !== null) yield step
      continue
    }

    if (step.slot !== null && parentId === TAGS_BLOCK_ID) {
      // A tag's colour (docs/plans/tag-colours.md): kept on a block directly
      // under Tags when it is one of the twelve names. Anything else reads as
      // unset, and the repair pass assigns one the next save writes.
      if (block.color != null && normalTagColor(block.color) !== null) insertTagColor.run(blockId, normalTagColor(block.color))
      // The tags it extends (docs/plans/t7-tag-inheritance.md), kept on a
      // block directly under Tags and resolved once every tag is read.
      if (block.extends.length > 0) lookups.pendingExtends.push({ tagId: blockId, names: block.extends })
      // Its task setting (docs/plans/t9-tag-driven-tasks.md), kept on a
      // block directly under Tags.
      if (block.tagTask !== null) lookups.pendingTagTasks.push({ tagId: blockId, task: block.tagTask })
      // Whether it joins every new clipping (Settings › PDFs), kept on a
      // block directly under Tags.
      if (block.tagClippings) insertTagClippings.run(blockId)
      // The tag its blocks' new children take, by name, resolved after.
      if (block.tagChildren !== null) lookups.pendingChildren.push({ tagId: blockId, name: block.tagChildren })
      if (block.textBy === 'formula') insertTagTextFormula.run(blockId) // Its rows' text built by a formula (docs/plans/built-text.md, D1).
    } else noteBuiltKeys(lookups.pendingBuilt, blockId, block) // A row's built-text keys, settled once its tags are in (D6).

    for (const [key, parsedRaw] of groupDrawerValues(block.properties)) {
      // Each value the line lists, one listed twice twice: the file holds
      // what the index wrote, and a save after the load writes it back
      // (EA13d; until then a load kept one, and that save dropped the other).
      const parsedValues = parsedRaw

      // A key with no value is no field: a tag's empty field is read from the
      // tag (P3), and the writer writes no line for an empty one.
      if (parsedValues.length === 0) continue

      const row = drawerFieldRow(lookups, blockId, key, block.tags, parsedValues)
      insertProp.run(row.id, blockId, row.key, row.value, row.source, row.propertyId, now, now)
      // The INSERT may have been ignored because a row already existed: read back the one of its definition, or
      // the loose one of its key (backlog #1374: two definitions of one name each keep a row).
      const existing = (row.propertyId === null ? findLoose.get(blockId, row.key) : findField.get(blockId, row.propertyId)) as { id: string } | undefined
      const actualPropId = existing?.id ?? row.id

      parsedValues.forEach(([val, refId], pos) => {
        // Every value needs a backing block, so the UI always has an outline
        // item to render rather than a bare pill.
        let actualRefId = refId
        let label = val
        if (actualRefId === null) {
          // A whole-line value: free text, or text holding pills (O5). Its
          // block holds the line as written, the label is its plain text, and
          // it stays unplaced like every value block the app makes. It used to
          // get a Library placement here, which counts as a second rendering
          // and turned the cell into a pill that can't be typed into.
          actualRefId = randomUUID()
          // Its id is the load's, so its time is its holder's, which it
          // can't be older than: the same at every read.
          insertValueBlock.run(actualRefId, val, blockCreatedAt, blockCreatedAt)
          label = stripOrgLinks(val)
        }
        insertValue.run(randomUUID(), actualPropId, label, actualRefId, pos, now, now)
      })
    }

    // The tag fields × took off this block (P3), by the keys their values
    // would carry. A key that names no definition is dropped, and so is a
    // mark on a field the block holds a value in: an edit outside Aleph
    // that wrote both shows the value.
    for (const key of block.hiddenKeys) {
      const propertyId = fieldOfKey(lookups, key)
      if (propertyId === null || findField.get(blockId, propertyId) !== undefined) continue
      insertHidden.run(blockId, propertyId, now)
    }

    // The Template rows taken out of this block, which the broadcast
    // leaves out (docs/plans/template-rows-you-delete.md): once the walk has
    // made every block, since a row may stand later in the folder.
    for (const sourceId of block.templateDeleted) declined.push([blockId, sourceId])

    // The list's view (V1, docs/plans/views.md). A field named by a key that
    // names no definition is dropped, and the rest of the view stays.
    // Not the Library's, which the folder's settings hold (EA12c).
    const view = readDrawerView(block, (key) => fieldOfKey(lookups, key))
    if (view !== null && blockId !== LIBRARY_BLOCK_ID) writeViewRow(db, blockId, view, now)
    yield step
  }
  for (const [blockId, sourceId] of declined) insertDeclined.run(blockId, sourceId, now, sourceId)
}

// ---------------------------------------------------------------------------
// The eleven repair passes
// ---------------------------------------------------------------------------

/**
 * Each tag's `Fields`, which every tag has, and its loose children (headings
 * typed under the tag in Emacs) moved into its `Template`. `:KIND:`
 * identifies each container: by name would mean a typo in Emacs destroys a
 * tag's schema, by position would mean a reorder does.
 */
export function ensureTagContainers(db: Database, now: number, among?: readonly string[]): void {
  const tagBlocks = statement(
    db,
    'SELECT p.block_id AS id, b.content AS name FROM placements p ' +
      'JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = @tags AND b.content != \'\' ' +
      `AND b.id NOT IN (SELECT block_id FROM trash)${amongIds(among, 'p.block_id')} ORDER BY p.position ASC`,
  ).all({ tags: TAGS_BLOCK_ID, ...amongParam(among) }) as Array<{ id: string; name: string }>
  if (tagBlocks.length === 0) return

  const findContainer = statement(
    db,
    'SELECT b.id AS id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? AND b.kind = ? AND b.id NOT IN (SELECT block_id FROM trash) ' +
      'ORDER BY p.position ASC LIMIT 1',
  )
  const insertContainer = statement(db, 'INSERT INTO blocks (id, content, type, kind, created_at, updated_at) VALUES (?, ?, NULL, ?, ?, ?)')
  const insertPlacement = statement(
    db,
    'INSERT OR IGNORE INTO placements (id, block_id, parent_id, position, created_at, is_reference) ' +
      'VALUES (?, ?, ?, ?, ?, ?)',
  )
  // Loose = a plain, live block. A search node on a tag page is not
  // template content: the copy seeded onto tagged blocks keeps its text and
  // loses its query, so each tagged block got a dead "(Untitled Search)".
  const looseChildren = statement(
    db,
    'SELECT p.id AS placement_id FROM placements p JOIN blocks b ON b.id = p.block_id ' +
      'WHERE p.parent_id = ? AND b.kind IS NULL ' +
      'AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position ASC',
  )
  const lastChildKey = statement(db, 'SELECT MAX(position) FROM placements WHERE parent_id = ?', { pluck: true })
  const countChildren = statement(db, 'SELECT COUNT(*) FROM placements WHERE parent_id = ?', { pluck: true })
  const reparent = statement(db, 'UPDATE placements SET parent_id = ?, position = ? WHERE id = ?')
  const bindingsFor = statement(db, 'SELECT property_id FROM tag_properties WHERE tag = ? ORDER BY position ASC')

  for (const tag of tagBlocks) {
    const bindings = (bindingsFor.all(tag.name) as Array<{ property_id: string }>).map(
      r => r.property_id,
    )
    let fieldsId = (findContainer.get(tag.id, FIELDS_KIND) as { id: string } | undefined)?.id
    // A tag has its Fields from the start (2026-10-13); one typed in Emacs
    // has none yet, and takes it here, first under the tag.
    if (fieldsId === undefined) {
      fieldsId = randomUUID()
      insertContainer.run(fieldsId, 'Fields', FIELDS_KIND, now, now)
      insertPlacement.run(randomUUID(), fieldsId, tag.id, indexToKey(0), now, 0)
    }
    // `is_reference = 1`: a binding REFERENCES the definition. Writing it
    // as a categorization would make the definition look like it lives
    // under the tag, and the distinction is lost on the next load.
    const holder = fieldsId
    bindings.forEach((propertyId, i) => {
      insertPlacement.run(randomUUID(), propertyId, holder, indexToKey(i), now, 1)
    })

    const loose = looseChildren.all(tag.id) as Array<{
      placement_id: string
    }>
    let templateId = (findContainer.get(tag.id, TEMPLATE_KIND) as { id: string } | undefined)?.id
    if (templateId === undefined && loose.length > 0) {
      templateId = randomUUID()
      insertContainer.run(templateId, 'Template', TEMPLATE_KIND, now, now)
      insertPlacement.run(randomUUID(), templateId, tag.id, indexToKey(1), now, 0)
    }
    if (templateId !== undefined && loose.length > 0) {
      // After what the container already holds. Numbering from a0 gave the
      // swept rows the same keys as the existing template content; into an
      // empty container, a0… is still right.
      const last = lastChildKey.get(templateId) as string | null
      const count = (countChildren.get(templateId) as number | undefined) ?? 0
      let key = last
      loose.forEach((row, i) => {
        try {
          key = last === null ? indexToKey(i) : generateKeyBetween(key, null)
        } catch { // why: a last key the order can't follow gives way to a key from the row's count, as an empty container numbers its rows; the row is kept either way.
          key = indexToKey(count + i)
        }
        reparent.run(templateId, key, row.placement_id)
      })
    }
  }
}

/**
 * Passes 5 and 6 of the load: what becomes of a block the file has no
 * heading for. A link or a value pointing at it makes it a row again.
 *
 * Shared with the open that skips the load (`compact.ts`): it drops what the
 * last write left out of the file, then settles the rest through here, so
 * the kept index ends where a rebuild of that file would. Returns the blocks
 * it gave a Library entry.
 */
/**
 * When a block something names with no heading was made: a node an older
 * file's drawer line names (FD5's `:key: [[id:…][label]]`), or one an edit
 * outside Aleph links. Aleph writes every value's heading, with its times,
 * since docs/plans/fields-as-rows.md; the load still reads the older lines
 * (History's versions, a line typed by hand), and dates such a block the same
 * at every read, so two loads of one file give it one time (EA13d: a join
 * that dated them by the load rewrote every one):
 *
 * - the moment its id holds, a UUIDv7's, to the minute, as a heading's
 *   `:CREATED:` holds one;
 * - for an id that holds none (a UUIDv4 from before EA12c, an id typed in
 *   Emacs), the earliest creation among the holders of a value naming it,
 *   to the minute: a value is typed into a block that stands already;
 * - null when neither says, for the load's clock.
 *
 * The save after the load writes its heading with that time.
 */
function namedTime(db: Database, id: string): number | null {
  const fromId = createdOfId(id)
  if (fromId !== null) return fromId
  const holders = statement(
    db,
    'SELECT MIN(b.created_at) FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
      'JOIN blocks b ON b.id = bp.block_id WHERE v.ref_block_id = ?',
    { pluck: true },
  ).get(id) as number | null | undefined
  return holders === null || holders === undefined ? null : Math.floor(holders / 60_000) * 60_000
}

/**
 * A row for a block something names with no heading: its label, and a
 * Library entry when a text links it (pass 5). False when it has one.
 */
export function makeStub(db: Database, uuid: string, label: string, withLibrary: boolean, now: number): boolean {
  // Per block: prepared once (`db/statements.ts`).
  if (statement(db, 'SELECT 1 FROM blocks WHERE id = ?').get(uuid) !== undefined) return false
  const made = namedTime(db, uuid) ?? now
  statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(uuid, label, made, made)
  if (withLibrary) {
    // After every Library entry, as a valid key: `z` plus four uuid
    // characters, which this used, is one fractional-indexing refuses.
    statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(
      randomUUID(),
      uuid,
      LIBRARY_BLOCK_ID,
      positionAfterLast(db, LIBRARY_BLOCK_ID),
      now,
    )
  }
  return true
}

export function settleUnheadedBlocks(
  db: Database,
  now: number,
  trashedSet: ReadonlySet<string>,
  behind?: ReadonlyMap<string, BehindEntry>,
  bareNamed: ReadonlySet<string> = new Set(), // the ids a Properties outline named by a bare line (#1830)
): string[] {
  const filed: string[] = []
  // 5. Resurrect referenced-but-unheaded blocks. A pill or a property value
  //    can point at a uuid with no heading; without a backing row the pill
  //    clicks through to nothing.
  //
  //    Inline-link targets become Library citizens: blocks the user
  //    mentioned, a code block's code aside (C3, #1307). Property-value-only
  //    targets get a row but no placement: a value block lives solely as that
  //    reference and should not acquire a Library home implicitly. A target in
  //    `trashedSet` gets a row so existing pills still render their label, but
  //    never a placement, so every "NOT IN trash" filter keeps hiding it.
  {
    const contentLinked = new Map<string, string>()
    for (const row of statement(db, 'SELECT content FROM blocks WHERE id NOT IN (SELECT block_id FROM trash) AND (kind IS NULL OR kind != ?)')
      .all(CODE_KIND) as Array<{ content: string }>) {
      for (const [uuid, label] of extractInlineLinks(row.content)) {
        if (!contentLinked.has(uuid)) contentLinked.set(uuid, label)
      }
    }
    const propLinked = new Map<string, string>()
    for (const row of statement(db, 'SELECT ref_block_id, value FROM block_property_values WHERE ref_block_id IS NOT NULL')
      .all() as Array<{ ref_block_id: string; value: string }>) {
      if ((propLinked.get(row.ref_block_id) ?? '') === '') propLinked.set(row.ref_block_id, row.value) // a label that names it wins (#1783)
    }

    const createStub = (uuid: string, label: string, withLibrary: boolean): boolean => makeStub(db, uuid, label, withLibrary, now)

    for (const [uuid, label] of contentLinked) {
      const library = !trashedSet.has(uuid)
      if (createStub(uuid, label, library) && library) filed.push(uuid)
    }
    for (const [uuid, label] of propLinked) {
      if (contentLinked.has(uuid) || (label === '' && bareNamed.has(uuid) && keepBareValueAsText(db, uuid, trashedSet, behind))) continue
      // A node a rename's catch-up left behind takes the name its note gives: its holders' labels
      // read its old name here and its new one there, whichever a load reads first (EA15b part 2d).
      createStub(uuid, behind?.get(uuid)?.name ?? label, false)
    }
  }

  // 6. A trashed block a value points at stays in the trash (EA4): the
  //    trash file holds it, and the value still shows its label. A value's
  //    block with no place, which the trash file leaves out, is a stub
  //    again from pass 5, out of the trash. Until EA4 this pass untrashed
  //    every block a value pointed at.

  return filed
}

/**
 * The passes below take `among`, a reload's (./reload.ts): the blocks, or
 * the parents, its writes touched. Without it they run over the workspace,
 * as a load runs them.
 */
const amongIds = (among: readonly string[] | undefined, column: string): string =>
  among === undefined ? '' : ` AND ${column} IN (SELECT value FROM json_each(@among))`
const amongParam = (among: readonly string[] | undefined): { among?: string } =>
  among === undefined ? {} : { among: JSON.stringify(among) }

/** Pass 2: a template mark with no source is a leftover. */
export function clearOrphanTemplateMarks(db: Database, among?: readonly string[]): void {
  statement(
    db,
    `UPDATE blocks SET template_tag = NULL WHERE template_tag IS NOT NULL AND template_source_id IS NULL${amongIds(among, 'id')}`,
  ).run(amongParam(among))
}

/** Pass 3: an empty template copy nothing was built on goes to the trash. */
export function trashTemplateGhosts(db: Database, now: number, among?: readonly string[]): void {
  statement(
    db,
    'INSERT OR REPLACE INTO trash (block_id, trashed_at) ' +
      'SELECT b.id, @now FROM blocks b ' +
      "WHERE b.template_tag IS NOT NULL AND b.content = '' AND b.note = '' AND b.task_state IS NULL " +
      '  AND b.id NOT IN (SELECT block_id FROM trash) ' +
      '  AND (SELECT COUNT(*) FROM placements WHERE block_id = b.id) = 1 ' +
      '  AND NOT EXISTS (' +
      '    SELECT 1 FROM placements cp JOIN blocks cb ON cb.id = cp.block_id ' +
      '    WHERE cp.parent_id = b.id AND cb.id NOT IN (SELECT block_id FROM trash)) ' +
      '  AND NOT EXISTS (SELECT 1 FROM block_property_values WHERE ref_block_id = b.id)' +
      amongIds(among, 'b.id'),
  ).run({ now, ...amongParam(among) })
}

/** Pass 10: a block twice under one parent keeps its earliest place; `among` names parents. */
export function collapseDuplicatePlacements(db: Database, among?: readonly string[]): void {
  statement(
    db,
    'DELETE FROM placements WHERE id IN (' +
      `SELECT id FROM placements WHERE true${amongIds(among, 'parent_id')} AND rowid NOT IN (` +
      `SELECT MIN(rowid) FROM placements WHERE true${amongIds(among, 'parent_id')} GROUP BY block_id, parent_id))`,
  ).run(amongParam(among))
}

function runRepairPasses(
  db: Database,
  now: number,
  sets: { trashedSet: Set<string>; held: ReadonlySet<string>; bareNamed: ReadonlySet<string> },
  opts: LoadOptions,
  pending: Pick<TreeLookups, 'pendingExtends' | 'pendingTagTasks' | 'pendingChildren' | 'pendingBuilt'>,
): void {
  const { trashedSet, held, bareNamed } = sets
  const { pendingExtends, pendingTagTasks, pendingChildren, pendingBuilt } = pending
  // 1. The org file is the source of truth: a heading that came back overrides
  //    its trash record, e.g. the user re-added it by editing the file. The
  //    trash file's own blocks stay trashed (EA4); one the org file holds
  //    again never left it (`graftTrash`).
  // The rows an entry holds are settled from the entries (16).
  db.prepare(
    'DELETE FROM trash WHERE root_id IS NULL AND block_id IN (SELECT id FROM blocks) AND block_id NOT IN (SELECT value FROM json_each(?))',
  ).run(JSON.stringify([...held]))

  // 1a. The tags each tag extends (T7), by the names the file gives. Before
  //     3a renames any tag, so a name means what the file says, and before
  //     3b', so a tag an `:EXTENDS:` brought into being takes a colour. Links
  //     that would close a cycle are dropped.
  loadTagExtends(db, pendingExtends, now)
  // And each tag's child tag, by its name, the same way.
  loadTagChildren(db, pendingChildren, now)
  // 1b. Each tag's task setting (T9): the mode word, and the field and its
  //     two options by the ids their links carry. A mode other than `on`
  //     or `off` reads as none.
  writeTagTasks(db, pendingTagTasks)

  // 2. Self-heal orphan template copies. A block with a template_tag but no
  //    source is a leftover; clearing the tag makes it ordinary content again
  //    and unblocks re-seeding if the user re-applies the tag.
  clearOrphanTemplateMarks(db)

  // 3. Trash empty template ghosts. DESTRUCTIVE, so the gates matter: the copy
  //    must have no children, no note, no checkbox, exactly one placement, and no inbound
  //    property value. Those preserve anything the user actually built on.
  trashTemplateGhosts(db, now)

  // 3b. Every tag's `Fields`, and a heading typed under a tag in Emacs into
  //     its `Template` (`ensureTagContainers`). MUST run before the template
  //     broadcast below: once `Fields` is a child of the tag block, a
  //     broadcast sourced from the tag block would clone the container onto
  //     every tagged block in the workspace.
  ensureTagContainers(db, now)

  // 3b'. Give every tag a colour (docs/plans/tag-colours.md). A tag typed in
  //      Emacs has no `:COLOR:`, and one with a name outside the twelve reads
  //      as unset; both take the next colour the walk gives, and the initial
  //      sync after this load writes it to the file. Idempotent: a tag with
  //      a colour keeps it.
  ensureTagColors(db)

  // 4. Broadcast each tag's template. Catches drift from direct org edits and
  //    brings blocks tagged before the template existed up to date.
  //    A tag no block carries still broadcasts when a tag that extends it
  //    is carried (T7): its Template reaches those blocks.
  if (opts.syncTagTemplate) {
    for (const tag of carriedTagsAndAncestors(db)) opts.syncTagTemplate(db, tag, now)
  }
  settleUnheadedBlocks(db, now, trashedSet, opts.behind, bareNamed)

  // 8. Each field row's source: `tag` when a tag of its block binds it,
  //    directly or through a tag it extends, `adhoc` otherwise. The tree
  //    pass read the direct bindings alone. A tag's empty fields have no row
  //    (P3, docs/plans/p3-tag-changes-without-a-row-per-block.md): they are
  //    read from the tag, so nothing is seeded per block.
  settleStoredSources(db)

  // 8b. A task a mapped field disagrees with, after an edit outside Aleph,
  //     takes the keyword's word (T9, Q7). The loader gives and takes no
  //     box: the file's keywords are the truth.
  reconcileTaskFieldsAtLoad(db, now)

  // 10. Collapse duplicate (block_id, parent_id) placements. A block cannot be
  //     a child of the same parent twice; duplicates make it render twice and
  //     trip React's duplicate-key warning. Keep the earliest row.
  collapseDuplicatePlacements(db)

  // 11. The FTS rebuild happens after COMMIT, in the caller.

  // 12. Schema blocks are configuration, so they get no entry of their own in
  //     the Library, whatever the file places there.
  dropSchemaBlocksFromLibrary(db)

  // 13. Calendar years, months and days have one home, under Calendar, and
  //     no entry in the Library, whatever the file places there.
  dropCalendarBlocksFromLibrary(db)

  // 13b. The calendar in date order, a day typed in Emacs out of place
  //      included.
  sortCalendar(db)

  // 13c. The clone surface's two repairs (./clone-repairs.ts): a day placed
  //      outside its month becomes a row holding its link, and a row that is
  //      one link and nothing else becomes a placement of the node, as its
  //      blur would make it. After the calendar settles, before filing.
  convertDayClonesToLinks(db)
  convertSoleLinkWrappers(db)
  // 13d. The tag each Calendar level gives its nodes, from the setting (../services/calendar-tags.ts): no file writes it.
  settleCalendarTags(db)
  // 13e. The rows tags with text formulas build, from their files' keys (docs/plans/built-text.md, D6): after every
  //      pass that gives, takes or renames a tag.
  settleBuiltRows(db, pendingBuilt)

  // 14a. Date values (./date-stamps.ts): a stamp line takes its value string.
  settleDateValues(db)

  // 15. The Library files itself (O7, ../services/library-filing.ts): tagged
  //     nodes, clones in two or more places, link targets with no place, and
  //     orphans. Last, so it sees every placement the passes above settled.
  reconcileAllLibraryFiling(db)

  // 15b. The Library in the order its pages were made (EA12, question 1),
  //      however the files list them.
  sortLibrary(db)

  // 16. What the trash holds, after the places the passes changed (EA4).
  settleTrashHeld(db)
}

/** `:MADE_AT:`'s place, from its link (`[[id:…]]`, labelled or not), or null. */
function madeAtId(written: string | null): string | null {
  if (written === null) return null
  const m = /\[\[id:([^\]]+)\]/.exec(written)
  return m === null ? null : present(m[1]).trim()
}
