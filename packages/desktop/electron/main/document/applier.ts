// Another device's writes, into the index (EA13b, docs/plans/ea13-devices-in-sync.md,
// §5): the reader's inverse. An import names the records, child lists and
// settings rows its updates changed; each is read from its bucket, compared
// with the index read in the document's form (`reader.ts`), and written
// where the two differ, with what the index derives from it: a label that
// follows its node written from the node's name, a tag's name from its tag
// block, a value written as its own line made a value block again, the
// Library's places from each record's mark. A record costs what it touches,
// where reading the files again would cost a month's file at each import.
//
// The session's triggers record every write, so the windows, the kept
// searches and the writer hear them as any write's. The document's own
// triggers name them too, and its translator finds nothing to write: the
// index now reads as the document does, which `devices.test.ts` holds.

import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { DAYS_BLOCK_ID,
  DOCUMENT_ROOTS,
  LIBRARY_BLOCK_ID,
  TAGS_BLOCK_ID,
  bucketOf,
  calendarOrder,
  dateOfId,
  formatOrgLink,
  generateNKeysBetween,
  labelOf,
  type DocumentEntry,
  type DocumentValue, present, now as clockNow } from '@aleph/shared'
import { createdOfId } from '@aleph/org'
import { asRelabel } from '../db/relabel.js'
import { foreignKeys, type ForeignKey } from '../db/foreign-keys.js'
import { statement } from '../db/statements.js'
import { dateInPlace } from '../services/calendar-dates.js'
import { sortCalendar } from '../services/calendar-blocks.js'
import { blockLabel } from '../services/code-blocks.js'
import { relabelRename } from '../services/labels.js'
import { libraryPosition, valueTargets } from '../services/library-filing.js'
import { stripOrgLinks } from '../services/org-links.js'
import { forgetCalendarTags, isCalendarTag, settleCalendarTags, settleCalendarTagsOf } from '../services/calendar-tags.js'
import { settleDateValues } from '../org-sync/date-stamps.js'
import { fieldRowId, fieldsOfGoneDefinitions, settleStoredSources } from '../services/tag-fields.js'
import { settleTrashHeld } from '../services/trash-held.js'
import { numberTagFieldSettings } from '../services/tag-field-settings.js'
import { applyLibraryView } from '../services/views.js'
import { settingsFromIndex } from '../workspace-settings.js'
import { listIn, recordIn, rowsIn, same, sameEntries, sameRecord } from './doc-read.js'
import type { Loro } from './loro.js'
import { NOT_KEPT, OWN, SETTINGS, SETTINGS_BY_TABLE, ownerOf, type BlockRecord, type DocumentReader, type SettingsRow, type SettingsTable } from './reader.js'
import type { BucketStore, Projection } from './store.js'
import { noteStranded } from './stranded.js'
import { TakenBuiltRows } from './taken-built-rows.js'
import { recordHash } from './translator.js'

/** What an import changed in the document: the records, the child lists and the settings rows, by the block each belongs to. */
export interface DocumentNames {
  records: Set<string>
  lists: Set<string>
  /** A settings table's name, to the owners whose rows changed. */
  settings: Map<string, Set<string>>
  /** The blocks it put in a list, for the repairs a merge leaves (`repairs.ts`). */
  inserted: Set<string>
}

export function noNames(): DocumentNames {
  return { records: new Set(), lists: new Set(), settings: new Map(), inserted: new Set() }
}

/**
 * What an import changed in a bucket, from Loro's diff: a record, its tags
 * or fields; a child list, and the blocks put in it; a settings row, by its
 * owner, a row's key's first part.
 */
export function nameChanges(doc: Loro.LoroDoc, before: Loro.OpId[], after: Loro.OpId[], into: DocumentNames): void {
  for (const [cid, diff] of doc.diff(before, after, false)) {
    const path = doc.getPathToContainer(cid)
    if (path === undefined || path.length === 0) continue
    const root = String(path[0])
    if (root === 'lists' && path.length === 2 && diff.type === 'list') {
      for (const d of diff.diff) if (d.insert !== undefined) for (const e of d.insert as unknown as DocumentEntry[]) into.inserted.add(e.b)
    }
    // A root map's own keys: records, lists or settings rows that came or went.
    const keys = path.length === 1 && diff.type === 'map' ? Object.keys(diff.updated) : path.length > 1 ? [String(path[1])] : []
    for (const key of keys) {
      if (root === 'blocks') into.records.add(key)
      else if (root === 'lists') into.lists.add(key)
      else if (SETTINGS_BY_TABLE.has(root)) {
        let owners = into.settings.get(root)
        if (owners === undefined) into.settings.set(root, (owners = new Set()))
        owners.add(ownerOf(present(SETTINGS_BY_TABLE.get(root)), key))
      }
    }
  }
}

/** What the index took. */
export interface Applied {
  /** The blocks whose own rows were written, came or went. */
  blocks: string[]
  /** The parents whose places were written again. */
  lists: number
  /** The settings rows' owners written again. */
  settings: number
  /** Lists left with an entry whose block the index doesn't hold yet: written again at the next import. */
  waiting: string[]
  /** The blocks those entries name: the translator keeps them in the document's lists while they wait (#111). */
  awaited: string[]
  /** The blocks it brought that the index held no row of. */
  made: string[]
  /** The blocks it gave a tag. */
  tagged: string[]
  /** The blocks it gave a text where they had none. */
  filled: string[]
  /** The blocks it put in a list or took out of one: their Library filing follows (`merge-upkeep.ts`). */
  placed: string[]
  /** The settings tables the import named. */
  tables: string[]
  /**
   * The records the index reads otherwise than the document even once it
   * took it: the translator writes them back (`project`).
   */
  unheld: string[]
  /**
   * With `later`: the blocks whose fields' sources it left to settle
   * (`settleStoredSources`), and whether it left the trash's held rows to
   * settle (`settleTrashHeld`). A take landing in parts settles both once
   * its parts are in: each costs the same for ten ids as for a thousand.
   */
  sources?: string[]
  trashHeld?: boolean
}

const LINK = /\[\[id:([^\][]+)\]\]/gu

/** The document's side: each record, list and settings row as its bucket holds it now. */
export class DocumentSide {
  constructor(private readonly store: BucketStore) {}

  /** `gone` is about to leave the index `db`: what stands under it is written down first (`stranded.ts`). */
  dropping(db: Database, gone: readonly string[]): void {
    noteStranded(db, this.store, gone)
  }

  /** `id`'s bucket, the least used going past the cache's size: a whole read keeps no more loaded than a write. */
  private doc(id: string): Loro.LoroDoc {
    const doc = this.store.doc(bucketOf(id, this.store.n))
    this.store.trim()
    return doc
  }

  /** A block's record, or null when its bucket holds none. */
  record(id: string): BlockRecord | null {
    return recordIn(this.doc(id), id)
  }

  /** A parent's child list, in order. */
  list(parent: string): DocumentEntry[] {
    return listIn(this.doc(parent), parent)
  }

  /** What the document holds for each block, as the translator reads it against the index. */
  project(projections: Iterable<[id: string, p: Projection | null]>): void {
    this.store.transaction(() => {
      for (const [id, p] of projections) this.store.project(id, p)
    })
  }

  /** The rows of `table` that belong to `owner`, by their key. */
  settings(table: SettingsTable, owner: string): SettingsRow[] {
    return rowsIn(this.doc(owner), table, owner)
  }
}

const minute = (ms: number) => Math.floor(ms / 60_000) * 60_000

/** The record keys the blocks row writes, beside `text` and `templateTag`. */
const COLUMNS = new Map(OWN.map(([column, key]) => [key, column]))
const TIME_KEYS = new Set(['created', 'updated', 'closed', 'repeat'])
const TRASH = SETTINGS.filter(t => t.table === 'trash')
// A trash row names its block with no foreign key in the schema: the check holds it to one as it would a declared key (#2009).
const UNDECLARED: Record<string, ForeignKey[]> = { trash: [{ column: 'block_id', parent: 'blocks', parentColumn: 'id', setNull: false }] }
const DEFINITIONS = SETTINGS.filter(t => t.table === 'property_definitions')

export class Applier {
  /** `property_definitions`' columns (`definitionColumns`). */
  private definitionCols: Array<{ name: string; notNull: boolean }> | undefined
  /** Each settings table's foreign keys, read once (`keysOf`). */
  private readonly keys = new Map<string, ForeignKey[]>()
  /** What a `write` left out of the index, named in its one log line. */
  private left: string[] = []

  constructor(
    private readonly db: Database,
    private readonly reader: DocumentReader,
    private readonly side: DocumentSide,
  ) {}

  /**
   * What `names` names, written into the index where it reads differently:
   * one transaction. With `later`, the fields' sources and the trash's held
   * rows are left for the caller to settle (`Applied.sources`, `trashHeld`).
   */
  apply(names: DocumentNames, now: number, later = false): Applied {
    return this.db.transaction(() => this.write(names, now, later))()
  }

  private write(names: DocumentNames, now: number, later: boolean): Applied {
    const db = this.db
    const reader = this.reader
    const side = this.side
    reader.begin()
    this.left = []

    // The records that read differently, and those the document no longer keeps.
    const written = new Map<string, BlockRecord>()
    const unkept: string[] = []
    // What the document holds of each, its hash: its projection once the index has taken it.
    const kept = new Map<string, string | null>()
    for (const id of names.records) {
      const doc = side.record(id)
      kept.set(id, doc === null ? null : recordHash(doc))
      const idx = reader.block(id)
      if (sameRecord(doc, idx)) continue
      if (doc !== null) written.set(id, doc)
      else if (idx !== null) unkept.push(id)
    }

    // Each written record's text, its following labels from its nodes' names
    // as this import leaves them.
    const filled = new Map<string, string>()
    const filling = new Set<string>()
    const contentRow = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?')
    // A row built here whose record's text is its typed text keeps its text, the built text (docs/plans/built-text.md, D10).
    const built = new TakenBuiltRows(db, written)
    const textOf = (id: string): string => (built.keeps(id) ? (contentRow.get(id) as { content: string }).content : fill(id))
    const contentOf = (id: string): { content: string; kind: string | null } | undefined => {
      const rec = written.get(id)
      if (rec === undefined) return contentRow.get(id) as { content: string; kind: string | null } | undefined
      return { content: textOf(id), kind: typeof rec.own['kind'] === 'string' ? rec.own['kind'] : null }
    }
    const fill = (id: string): string => {
      const done = filled.get(id)
      if (done !== undefined) return done
      const text = String(written.get(id)?.own['text'] ?? '')
      // Two rows naming each other: the inner one reads the index's name.
      if (filling.has(id)) return (contentRow.get(id) as { content: string } | undefined)?.content ?? text
      filling.add(id)
      const out = this.fillLabels(text, contentOf)
      filling.delete(id)
      filled.set(id, out)
      return out
    }
    const tagName = (tagId: string): string => (tagId.startsWith('name:') ? tagId.slice(5) : (contentOf(tagId)?.content ?? tagId))

    // A tag renamed: its carriers, template copies and bindings take the
    // name, as a rename's own writes do (`renameTag`), which the document
    // keeps by the tag's id.
    const isTag = statement(db, `SELECT 1 FROM placements WHERE block_id = ? AND parent_id = '${TAGS_BLOCK_ID}'`, { pluck: true })
    const before = new Map<string, { content: string; kind: string | null }>()
    for (const id of written.keys()) {
      const was = contentRow.get(id) as { content: string; kind: string | null } | undefined
      if (was !== undefined) before.set(id, was)
    }
    for (const [id, was] of before) {
      const to = textOf(id)
      if (was.content === to || was.content === '' || isTag.get(id) === undefined) continue
      asRelabel(db, () => {
        db.prepare('UPDATE block_tags SET tag = ? WHERE tag = ?').run(to, was.content)
        db.prepare('UPDATE blocks SET template_tag = ? WHERE template_tag = ?').run(to, was.content)
        db.prepare('UPDATE tag_properties SET tag = ? WHERE tag = ?').run(to, was.content)
      })
    }

    // A node renamed: the rows whose labels followed it follow, keeping
    // their edit times. First, so a row the import writes takes the
    // document's text, a label of its own included.
    for (const [id, was] of before) {
      const rec = present(written.get(id))
      relabelRename(db, id, was, { content: textOf(id), kind: typeof rec.own['kind'] === 'string' ? rec.own['kind'] : null }, now)
    }
    for (const [id, rec] of written) this.writeRow(id, rec, textOf(id), tagName)
    // A row's field and hidden mark name their definition by a foreign key:
    // the definition goes first (2026-11-30).
    let settings = this.writeSettingsOf(DEFINITIONS, names, contentOf, now)
    // A definition renamed: the rows holding its field read the new name, as a
    // load of the files names them and as a rename's own write does. The
    // holders' records are unchanged, so their fields are not written again.
    const rename = statement(
      db,
      `UPDATE block_properties SET key = (SELECT content FROM blocks WHERE id = block_properties.property_id) WHERE property_id = ? AND key != (SELECT content FROM blocks WHERE id = block_properties.property_id)`,
    )
    for (const id of written.keys()) rename.run(id)
    const fieldsWritten: string[] = []
    const tagged: string[] = []
    // The nodes the values written named, before and after: a field holding
    // a node with a row files it (docs/plans/exact-clones.md, revised
    // 2026-11-19), so their filing follows.
    const named = new Set<string>()
    for (const [id, rec] of written) {
      if (this.writeTags(id, rec.tags.map(tagName), now)) tagged.push(id)
      this.writeHidden(id, (rec.own['hidden'] as string[] | undefined) ?? [], now)
      this.writeDeclined(id, (rec.own['templateDeleted'] as string[] | undefined) ?? [], now)
      if (this.writeFields(id, rec, tagName, contentOf, now, named)) fieldsWritten.push(id)
    }
    // A date value's string is its stamp's date, as a load settles it (`settleDateValues`).
    settleDateValues(db, fieldsWritten)

    // The trash, which says whether a day holds a row and which of two tags
    // of one name is live; then the lists, the Library's marks and each
    // block's places in order; then the other settings, which name tags by
    // their place under Tags.
    settings += this.writeSettingsOf(TRASH, names, contentOf, now)
    const waiting: string[] = []
    const awaited = new Set<string>()
    const placed = new Set<string>()
    const stays = new Set<string>()
    let lists = 0
    for (const parent of names.lists) {
      if (parent === LIBRARY_BLOCK_ID) continue
      const r = this.writeList(parent, side.list(parent), now, { placed, stays, awaited })
      if (r === 'written' || r === 'waiting') lists++
      if (r === 'waiting') waiting.push(parent)
    }
    for (const [id, was] of before) this.redated(id, was.content, textOf(id))
    for (const [id, rec] of written) {
      this.writeLibrary(id, rec.own['lib'] === 1)
      this.writePlaces(id, rec.own['places'] as string[] | undefined)
    }
    settings += this.writeSettingsOf(SETTINGS.filter(t => t.table !== 'trash' && t.table !== 'property_definitions'), names, contentOf, now)
    // Each built row's line, from its record and the tags written, by the rule a load reads the files by.
    built.settle(text => this.fillLabels(text, contentOf), names.settings.get('tag_text_formulas') ?? [])
    // The Library's view row follows its setting (EA13c).
    if ([...(names.settings.get('workspace_settings') ?? [])].some(key => key.startsWith('["library"'))) {
      applyLibraryView(db, settingsFromIndex(db).library, now)
    }

    // A block the document keeps no record of went for good, unless the
    // index, with the rest written, reads none of it either: a day whose
    // last row went to the trash, a value written as its line. A year, month
    // or day stays while rows stand under it: one device emptied it as the
    // other gave it a row, and the translator writes its record again.
    reader.begin()
    const gone = unkept.filter(id => reader.block(id) !== null && reader.calendarDepth(id) === null)
    for (const ref of valueTargets(db, gone)) named.add(ref)
    // A row standing under a block gone loses that place with it: one left with none goes to the Trash as the take ends
    // (`stranded.ts`, #1956), and the filing of one with another place follows (#1875).
    this.side.dropping(db, gone)
    const under = statement(db, 'SELECT block_id FROM placements WHERE parent_id = ?', { pluck: true })
    for (const id of gone) for (const child of under.all(id) as string[]) placed.add(child)
    for (const id of gone) this.drop(id)

    // The tag each Calendar level gives (../services/calendar-tags.ts): the
    // whole Calendar's when the setting came, or one of its tags was written,
    // trashed or restored; else the rows of the blocks written and placed.
    const settingKeys = [...(names.settings.get('workspace_settings') ?? [])]
    if (settingKeys.some(key => key.startsWith('["calendarTags"'))) forgetCalendarTags(db)
    if (
      settingKeys.some(key => key.startsWith('["calendarTags"')) ||
      [...written.keys(), ...gone, ...(names.settings.get('trash') ?? [])].some(id => isCalendarTag(db, id))
    ) {
      settleCalendarTags(db)
    } else {
      settleCalendarTagsOf(db, new Set([...written.keys(), ...placed]))
    }

    const touched = [...written.keys(), ...gone]
    const sources = touched.length > 0 ? [...new Set([...fieldsWritten, ...written.keys()])] : []
    const trashHeld = (names.settings.get('trash')?.size ?? 0) > 0 || names.lists.size > 0
    if (!later) {
      if (sources.length > 0) settleStoredSources(db, sources)
      if (trashHeld) settleTrashHeld(db)
    }
    if (this.left.length > 0) {
      console.warn(`[document] ${this.left.length} rows name a block or a field the index doesn't hold, left out of it (${this.left.slice(0, 5).join(', ')})`)
    }
    return {
      ...(later ? { sources, trashHeld } : {}),
      blocks: touched,
      lists,
      settings,
      waiting,
      awaited: [...awaited],
      made: [...written.keys()].filter(id => !before.has(id)),
      tagged,
      filled: [...written.keys()].filter(id => (before.get(id)?.content ?? '') === '' && textOf(id) !== ''),
      placed: [...placed, ...named],
      tables: [...names.settings.keys()],
      // A year, month or day kept in its place, whatever the document's list
      // said: the translator writes its record and its parent's list again.
      unheld: [...new Set([...this.project(kept), ...stays])],
    }
  }

  /**
   * Each record the import named, its projection set to what the document
   * holds now. The translator writes a record only where the index reads
   * otherwise than its projection, and an import changes the document under
   * it: a day another device gave its first row, then emptied here, kept
   * its record. The records the index reads otherwise even now are the
   * translator's to write back: a day the merge left empty while each
   * device saw another row in it, or gave a row while the other emptied it.
   */
  private project(kept: ReadonlyMap<string, string | null>): string[] {
    const reader = this.reader
    reader.begin()
    const unheld: string[] = []
    const projections: Array<[string, Projection | null]> = []
    for (const [id, hash] of kept) {
      const rec = reader.block(id)
      if ((rec === null ? null : recordHash(rec)) !== hash) unheld.push(id)
      projections.push([id, hash === null ? null : { hash, names: reader.names(id) }])
    }
    this.side.project(projections)
    return unheld
  }

  /** The settings rows of `tables` the import named, written where they read differently. */
  private writeSettingsOf(
    tables: readonly SettingsTable[],
    names: DocumentNames,
    contentOf: (id: string) => { content: string; kind: string | null } | undefined,
    now: number,
  ): number {
    const reader = this.reader
    const side = this.side
    reader.begin()
    let settings = 0
    const byKey = (a: SettingsRow, b: SettingsRow) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0)
    for (const table of tables) {
      const owners = names.settings.get(table.table) ?? new Set<string>()
      if (owners.size === 0) continue
      if (table.table === 'tag_properties') {
        // The index keeps a binding by its tag's name: each name's rows,
        // whichever of its tags the document keeps them under.
        reader.begin()
        const tagNames = new Set([...owners].map(owner => (owner.startsWith('name:') ? owner.slice(5) : contentOf(owner)?.content)).filter((n): n is string => n !== undefined))
        for (const name of tagNames) {
          const want = reader.tagOwners(name).flatMap(owner => side.settings(table, owner).map(r => ({ key: `${name}/${r.key.slice(owner.length + 1)}`, value: r.value })))
          const had = reader.settings(table, reader.tagId(name)).map(r => ({ key: `${name}/${r.key.slice(reader.tagId(name).length + 1)}`, value: r.value }))
          if (same(had.sort(byKey), want.sort(byKey))) continue
          this.writeSettings(table, `name:${name}`, want.map(r => ({ key: `name:${r.key}`, value: r.value })), contentOf, now)
          settings++
        }
        continue
      }
      for (const owner of owners) {
        const want = side.settings(table, owner)
        if (same(reader.settings(table, owner, true).sort(byKey), want)) continue
        this.writeSettings(table, owner, want, contentOf, now)
        settings++
      }
    }
    reader.begin()
    return settings

  }

  /** `[[id:X]]` as the label that follows X: its name. */
  private fillLabels(text: string, contentOf: (id: string) => { content: string; kind: string | null } | undefined): string {
    if (!text.includes('[[id:')) return text
    return text.replace(LINK, (whole, target: string) => {
      const node = contentOf(target)
      return node === undefined ? whole : formatOrgLink(target, blockLabel(node.content, node.kind))
    })
  }

  /** The block's own row, where any column reads differently. */
  private writeRow(id: string, rec: BlockRecord, content: string, tagName: (id: string) => string): void {
    const db = this.db
    const had = statement(db, 'SELECT * FROM blocks WHERE id = ?').get(id) as Record<string, string | number | null> | undefined
    const row: Record<string, string | number | null> = {
      content,
      kind: null,
      template_tag: typeof rec.own['templateTag'] === 'string' ? tagName(rec.own['templateTag']) : null,
      note: '',
    }
    for (const [key, column] of COLUMNS) {
      const v = rec.own[key]
      if (v === undefined) {
        if (!(column in row)) row[column] = null
        continue
      }
      // The files keep a time to the minute: the index keeps its own seconds within it.
      if (TIME_KEYS.has(key) && had !== undefined && typeof had[column] === 'number' && minute(had[column] as number) === v) row[column] = present(had[column])
      else row[column] = v as string | number
    }
    // Every block the files write has its times, a value's heading too
    // (docs/plans/fields-as-rows.md). A record with none, which a build
    // before it wrote for a value with no heading, keeps the times the block
    // has, and a new one takes its id's, as a load of a heading with no
    // `:CREATED:` does.
    if (row['created_at'] === null) {
      if (had !== undefined) {
        row['created_at'] = had['created_at'] ?? null
        row['updated_at'] ??= had['updated_at'] ?? null
      } else {
        row['created_at'] = createdOfId(id) ?? clockNow()
      }
    }
    row['updated_at'] ??= present(row['created_at'])
    if (had !== undefined && Object.entries(row).every(([c, v]) => had[c] === v)) return
    const cols = Object.keys(row)
    if (had === undefined) {
      // Kept by its text (`statement`): a row's columns are the same few sets, and preparing it anew was half a new row's cost (EA15b part 7).
      statement(db, `INSERT INTO blocks (id, ${cols.join(', ')}) VALUES (@id, ${cols.map(c => `@${c}`).join(', ')})`).run({ id, ...row })
    } else {
      const changed = cols.filter(c => had[c] !== row[c])
      statement(db, `UPDATE blocks SET ${changed.map(c => `${c} = @${c}`).join(', ')} WHERE id = @id`).run({ id, ...Object.fromEntries(changed.map(c => [c, row[c]])) })
    }
  }

  /** A block's tags written again where they read differently; true when it gained one. */
  private writeTags(id: string, names: readonly string[], now: number): boolean {
    const db = this.db
    // Its own tags: one its Calendar level gives is no part of its record (../services/calendar-tags.ts).
    const had = new Set(statement(db, 'SELECT tag FROM block_tags WHERE block_id = ? AND implied = 0', { pluck: true }).all(id) as string[])
    const want = new Set(names)
    let gained = false
    for (const t of had) if (!want.has(t)) statement(db, 'DELETE FROM block_tags WHERE block_id = ? AND tag = ?').run(id, t)
    for (const t of want) {
      if (had.has(t)) continue
      // One its level gives already becomes its own.
      const own = statement(db, 'UPDATE block_tags SET implied = 0, created_at = ? WHERE block_id = ? AND tag = ? AND implied = 1').run(now, id, t).changes > 0
      if (!own) statement(db, 'INSERT INTO block_tags (block_id, tag, created_at) VALUES (?, ?, ?)').run(id, t, now)
      gained = true
    }
    return gained
  }

  /** The Template rows taken out of the block (docs/plans/template-rows-you-delete.md), in the order taken. */
  private writeDeclined(id: string, sources: readonly string[], now: number): void {
    const db = this.db
    const had = statement(db, 'SELECT source_id FROM block_template_declines WHERE block_id = ? ORDER BY created_at, rowid', { pluck: true }).all(id) as string[]
    if (same(had, sources)) return
    statement(db, 'DELETE FROM block_template_declines WHERE block_id = ?').run(id)
    const insert = statement(
      db,
      'INSERT OR IGNORE INTO block_template_declines (block_id, source_id, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)',
    )
    for (const s of sources) insert.run(id, s, now, s)
  }

  /** The fields the block hides, written again where they read differently: a mark naming a definition the index doesn't hold is left out. */
  private writeHidden(id: string, all: readonly string[], now: number): void {
    const db = this.db
    const defined = statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?', { pluck: true })
    const fields = all.filter(f => {
      if (defined.get(f) !== undefined) return true
      this.left.push(`hidden ${id} ${f}`)
      return false
    })
    const had = statement(db, 'SELECT property_id FROM block_hidden_fields WHERE block_id = ? ORDER BY created_at, rowid', { pluck: true }).all(id) as string[]
    if (same(had, fields)) return
    statement(db, 'DELETE FROM block_hidden_fields WHERE block_id = ?').run(id)
    for (const f of fields) statement(db, 'INSERT INTO block_hidden_fields (block_id, property_id, created_at) VALUES (?, ?, ?)').run(id, f, now)
  }

  /**
   * The block's fields written again where they read differently: its rows
   * and values, as a load writes a drawer (`load.ts`, `writeTree`). A value
   * written as its own line is a value block of its own again.
   */
  private writeFields(
    id: string,
    rec: BlockRecord,
    tagName: (id: string) => string,
    contentOf: (id: string) => { content: string; kind: string | null } | undefined,
    now: number,
    named: Set<string>,
  ): boolean {
    const db = this.db
    const idx = this.reader.block(id)
    if (idx !== null && same(Object.fromEntries(idx.fields), Object.fromEntries(rec.fields))) return false
    // A field whose definition went for good reads as the index holds it: a
    // load of the files made it a field of its own, which stays with its
    // values, and the record follows when the holder is next written
    // (2026-11-30).
    const defined = statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?', { pluck: true })
    const gone = new Set([...rec.fields.keys()].filter(f => !f.startsWith('key:') && defined.get(f) === undefined))
    const keep =
      gone.size === 0
        ? []
        : (
            statement(db, `SELECT id, key FROM block_properties WHERE block_id = ? AND property_id IS NULL AND source != 'trashed'`).all(id) as Array<{
              id: string
              key: string
            }>
          )
            .filter(r => !rec.fields.has(`key:${r.key}`))
            .map(r => r.id)
    const kept = JSON.stringify(keep)
    for (const ref of valueTargets(db, [id])) named.add(ref)
    // What the block's values were: a value's line is the load's own block, made again with it.
    const refs = statement(
      db,
      `SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
        WHERE bp.block_id = ? AND bp.source != 'trashed' AND v.ref_block_id IS NOT NULL AND bp.id NOT IN (SELECT value FROM json_each(?))`,
      { pluck: true },
    ).all(id, kept) as string[]
    const lines = refs.filter(ref => this.isLine(ref))
    statement(
      db,
      `DELETE FROM block_property_values WHERE property_id IN (SELECT id FROM block_properties WHERE block_id = ? AND source != 'trashed') AND property_id NOT IN (SELECT value FROM json_each(?))`,
    ).run(id, kept)
    statement(db, `DELETE FROM block_properties WHERE block_id = ? AND source != 'trashed' AND id NOT IN (SELECT value FROM json_each(?))`).run(id, kept)
    for (const ref of lines) {
      if (statement(db, 'SELECT 1 FROM block_property_values WHERE ref_block_id = ?', { pluck: true }).get(ref) === undefined) {
        statement(db, 'DELETE FROM blocks WHERE id = ?').run(ref)
      }
    }
    const tags = rec.tags.map(tagName)
    const bound = statement(db, 'SELECT 1 FROM tag_properties WHERE tag = ? AND property_id = ?', { pluck: true })
    const defName = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true })
    const fields = [...rec.fields].sort(([, a], [, b]) => a.o - b.o)
    // A value written as its own line is dated as its holder, as a load dates it.
    const holderMade = minute((statement(db, 'SELECT created_at FROM blocks WHERE id = ?', { pluck: true }).get(id) as number | undefined) ?? now)
    const held = statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
    for (const [field, { v }] of fields) {
      if (gone.has(field)) {
        this.left.push(`field ${id} ${field}`)
        continue
      }
      const propertyId = field.startsWith('key:') ? null : field
      const key = propertyId === null ? field.slice(4) : ((defName.get(propertyId) as string | undefined) ?? propertyId)
      // A value naming a block the index holds no row of is left out, as a
      // delete of that block leaves its holder: one device took the node
      // away for good as another edited the row holding it, and the merge
      // kept the row with the value and no node (EA15b part 7). Its insert
      // failed the foreign key, and no take landed after it. The record
      // then reads otherwise than the index, and the translator writes the
      // value out of it (`unheld`).
      const values = v.map(value => this.indexValue(value, contentOf, holderMade)).filter(x => held.get(x.ref) !== undefined)
      if (values.length === 0) continue
      const source = propertyId !== null && tags.some(t => bound.get(t, propertyId) !== undefined) ? 'tag' : 'adhoc'
      const rowId = propertyId !== null ? fieldRowId(id, propertyId) : randomUUID()
      statement(
        db,
        'INSERT OR REPLACE INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      ).run(rowId, id, key, values.map(x => x.label).join(', '), source, propertyId, now, now)
      values.forEach((x, pos) => {
        named.add(x.ref)
        statement(db, 'INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)').run(
          randomUUID(),
          rowId,
          x.label,
          x.ref,
          pos,
          now,
          now,
        )
      })
    }
    return true
  }

  /** A value as the index keeps it: its label and the block it names, a line's own made for it, dated `made`. */
  private indexValue(value: DocumentValue, contentOf: (id: string) => { content: string; kind: string | null } | undefined, made: number): { label: string; ref: string } {
    if (typeof value === 'string') {
      const line = this.fillLabels(value, contentOf)
      const ref = randomUUID()
      statement(this.db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(ref, line, made, made)
      return { label: stripOrgLinks(line), ref }
    }
    if (value.label !== undefined) return { label: value.label, ref: value.ref }
    const node = contentOf(value.ref)
    const label = node === undefined ? '' : labelOf(node.content, node.kind, stripOrgLinks)
    return { label, ref: value.ref }
  }

  /**
   * The rows of `table` that belong to `owner`, written as the document
   * holds them, but for a row naming a block or a field the index doesn't
   * hold (`holdsTargets`).
   */
  private writeSettings(
    table: SettingsTable,
    owner: string,
    rows: readonly SettingsRow[],
    contentOf: (id: string) => { content: string; kind: string | null } | undefined,
    now: number,
  ): void {
    const db = this.db
    if (table.table === 'property_definitions') {
      this.writeDefinition(owner, rows[0], now)
      return
    }
    const where = table.where === undefined || table.undoKept === true ? '' : ` AND ${table.where}`
    // A binding names its tag by name.
    const by = table.table === 'tag_properties' ? (owner.startsWith('name:') ? owner.slice(5) : (contentOf(owner)?.content ?? null)) : owner
    if (table.owner === null) statement(db, `DELETE FROM ${table.table} WHERE 1${where}`).run()
    else if (by !== null) statement(db, `DELETE FROM ${table.table} WHERE ${table.owner} = ?${where}`).run(by)
    if (by === null) return
    const columns = new Set(statement(db, `SELECT name FROM pragma_table_info(?, 'main')`, { pluck: true }).all(table.table) as string[])
    for (const row of rows) {
      const out: Record<string, string | number | null> = {}
      if (table.owner === null) {
        for (const c of table.key) out[c] = 1
      } else {
        // The last part takes the rest: an image's path holds slashes.
        const parts = row.key.split('/')
        const tail = parts.splice(table.key.length - 1).join('/')
        table.key.forEach((c, i) => (out[c] = c === table.owner ? by : i === table.key.length - 1 ? tail : present(parts[i])))
      }
      for (const [c, v] of Object.entries(row.value)) out[c] = v
      // A trail's end whose label follows its node takes the node's name.
      if (table.table === 'block_trails') {
        for (const end of ['from', 'to'] as const) {
          const target = out[`${end}_id`]
          if (typeof target === 'string' && out[`${end}_label`] === undefined) {
            const node = contentOf(target)
            out[`${end}_label`] = node === undefined ? '' : blockLabel(node.content, node.kind)
          }
        }
      }
      if (!this.holdsTargets(table.table, row.key, out)) continue
      for (const c of NOT_KEPT) if (columns.has(c) && c !== 'root_id') out[c] = now
      const cols = Object.keys(out).filter(c => columns.has(c))
      statement(db, `INSERT OR REPLACE INTO ${table.table} (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => out[c]))
    }
    // A field's tags as its drawer orders them: each device numbered its own row first, and the merge holds both (#1940).
    if (table.table === 'tag_field_settings') numberTagFieldSettings(db, by)
  }

  /**
   * A field's definition written as the document holds it, in place: a
   * delete of its row cascades to the tags that bind the field, its per-tag
   * settings and the rows hiding it, and is refused while rows hold its
   * value (2026-11-30). Every column but its id and its making time takes
   * the record's value; a nullable one the record leaves out is null, and a
   * NOT NULL one it leaves out stays as it stands.
   */
  private writeDefinition(id: string, row: SettingsRow | undefined, now: number): void {
    const db = this.db
    if (row === undefined) {
      // Its holders' fields first: a load of the files reads them as fields
      // of their own, and the delete is no longer refused.
      fieldsOfGoneDefinitions(db, [id])
      statement(db, 'DELETE FROM property_definitions WHERE id = ?').run(id)
      return
    }
    const out: Record<string, string | number | null> = { id, ...row.value }
    if (!this.holdsTargets('property_definitions', row.key, out)) return
    const held = statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?', { pluck: true }).get(id) !== undefined
    if (!held) {
      out['created_at'] = now
      out['updated_at'] = now
      const cols = Object.keys(out).filter(c => this.definitionColumns().some(d => d.name === c))
      statement(db, `INSERT INTO property_definitions (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => out[c]))
      return
    }
    const set: string[] = []
    const values: Array<string | number | null> = []
    for (const { name, notNull } of this.definitionColumns()) {
      if (name === 'id' || name === 'created_at') continue
      const v = name === 'updated_at' ? now : out[name]
      if (v === undefined && notNull) continue
      set.push(`${name} = ?`)
      values.push(v ?? null)
    }
    statement(db, `UPDATE property_definitions SET ${set.join(', ')} WHERE id = ?`).run(...values, id)
  }

  /**
   * Whether the index holds every block or field a settings row names: a
   * key that sets null on delete is set null in `out`, and a row naming
   * anything else the index lacks is named in `left`, to be left out, as the
   * key's cascade would leave it. The record keeps such a row: it keeps no
   * record of a year, month or day the files leave out, so a row naming a
   * block the index lacks is no proof the block is gone (2026-11-30). One
   * the Trash names is made from its date, as a load makes it (#2073).
   */
  private holdsTargets(table: string, key: string, out: Record<string, string | number | null>): boolean {
    let keys = this.keys.get(table)
    if (keys === undefined) this.keys.set(table, (keys = [...foreignKeys(this.db, table), ...(UNDECLARED[table] ?? [])]))
    for (const k of keys) {
      const target = out[k.column]
      if (target === undefined || target === null || statement(this.db, `SELECT 1 FROM ${k.parent} WHERE ${k.parentColumn} = ?`).get(target) !== undefined) continue
      if (table === 'trash' && dateInPlace(this.db, String(target))) continue
      if (k.setNull) out[k.column] = null
      else {
        this.left.push(`${table} ${key}`)
        return false
      }
    }
    return true
  }

  /** `property_definitions`' columns, read once. */
  private definitionColumns(): ReadonlyArray<{ name: string; notNull: boolean }> {
    this.definitionCols ??= (statement(this.db, `SELECT name, "notnull" AS required FROM pragma_table_info('property_definitions')`).all() as Array<{ name: string; required: number }>).map(
      c => ({ name: c.name, notNull: c.required === 1 }),
    )
    return this.definitionCols
  }

  /**
   * A parent's places brought to the document's list: the places at its
   * start and its end that read alike stay, and the ones between are
   * written, each keeping its id, at keys between their neighbours. A year,
   * month or day the files leave out keeps its place, and its key: the keys
   * written stop short of it, and the calendar's list is put in date order
   * after, as a reload puts it (EA11). One that rows stand under here
   * keeps its place too, into `stays`, where the document's list left it
   * out: the other device emptied it as this one gave it a row, and the
   * translator writes it again (EA13d's probe). An entry whose block the
   * index doesn't hold yet waits for the import that brings it, its block in
   * `awaited` (#111).
   */
  private writeList(
    parent: string,
    entries: readonly DocumentEntry[],
    now: number,
    into: { placed: Set<string>; stays: Set<string>; awaited: Set<string> },
  ): 'same' | 'written' | 'waiting' {
    const { placed, stays, awaited } = into
    const db = this.db
    const exists = statement(db, 'SELECT 1 FROM blocks WHERE id = ?', { pluck: true })
    // A parent the index doesn't hold: a day another device made and left
    // out of the files (its rows went to the trash before this computer took
    // it) is made from its date, under the year and the month the document
    // holds (`dateInPlace`, #2073); anything else waits for the import that brings it.
    if (parent !== DOCUMENT_ROOTS && exists.get(parent) === undefined) {
      // An empty list of a block gone has nothing to place (EA13c: a new computer reads every list).
      if (entries.length === 0) return 'same'
      if ((dateOfId(parent)?.d ?? null) === null || !dateInPlace(db, parent)) {
        for (const e of entries) awaited.add(e.b)
        return 'waiting'
      }
      this.reader.begin()
    }
    const seen = new Set<string>()
    let waiting = false
    const target: DocumentEntry[] = []
    for (const e of entries) {
      if (seen.has(e.b)) continue
      seen.add(e.b)
      if (exists.get(e.b) === undefined) {
        waiting = true
        awaited.add(e.b)
        continue
      }
      target.push(e.r === 1 ? { b: e.b, r: 1 } : { b: e.b })
    }
    const visible = this.reader.list(parent)
    if (sameEntries(visible, target)) return waiting ? 'waiting' : 'same'
    // The Calendar's, a year's or a month's: a year, month or day the
    // document's list leaves out that something under it holds here stays.
    const depth = parent === DAYS_BLOCK_ID ? 0 : this.reader.calendarDepth(parent)
    const wanted = new Set(target.map(e => e.b))
    if (depth !== null && depth < 3) {
      for (const e of visible) if (!wanted.has(e.b) && this.reader.calendarDepth(e.b) === depth + 1) stays.add(e.b)
    }
    // The blocks that come into the list or leave it.
    const had = new Set(visible.map(e => e.b))
    const wants = new Set(target.map(e => e.b))
    for (const b of had) if (!wants.has(b)) placed.add(b)
    for (const b of wants) if (!had.has(b)) placed.add(b)
    const pid = parent === DOCUMENT_ROOTS ? null : parent
    const rows = (
      pid === null
        ? statement(db, 'SELECT id, block_id, position, is_reference FROM placements WHERE parent_id IS NULL').all()
        : statement(db, 'SELECT id, block_id, position, is_reference FROM placements WHERE parent_id = ?').all(pid)
    ) as Array<{ id: string; block_id: string; position: string; is_reference: number }>
    const byBlock = new Map(rows.map(r => [r.block_id, r]))
    let start = 0
    let end = 0
    const alike = (x: DocumentEntry, y: DocumentEntry) => x.b === y.b && (x.r ?? 0) === (y.r ?? 0)
    while (start < visible.length && start < target.length && alike(present(visible[start]), present(target[start]))) start++
    while (end < visible.length - start && end < target.length - start && alike(present(visible[visible.length - 1 - end]), present(target[target.length - 1 - end]))) end++
    const lo = start > 0 ? present(byBlock.get(present(visible[start - 1]).b)).position : null
    let hi = end > 0 ? present(byBlock.get(present(visible[visible.length - end]).b)).position : null
    // A place the document's list leaves out, between the two: the keys stop short of it.
    const shown = new Set(visible.map(e => e.b))
    for (const r of rows) {
      if (shown.has(r.block_id) || (lo !== null && r.position <= lo)) continue
      if (hi === null || r.position < hi) hi = r.position
    }
    const middle = target.slice(start, target.length - end)
    const keep = new Set([...wanted, ...stays])
    for (const e of visible.slice(start, visible.length - end)) {
      if (!keep.has(e.b)) statement(db, 'DELETE FROM placements WHERE id = ?').run(present(byBlock.get(e.b)).id)
    }
    let keys: string[]
    try {
      keys = generateNKeysBetween(lo, hi, middle.length)
    } catch {
      // why: neighbours the index holds out of order have no keys between them; the whole list is written again, which gives every row a fresh key.
      return this.writeWhole(pid, target, byBlock, now, stays) ?? (waiting ? 'waiting' : 'written')
    }
    middle.forEach((e, i) => {
      const had = byBlock.get(e.b)
      const ref = e.r === 1 ? 1 : 0
      if (had === undefined) {
        statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)').run(randomUUID(), e.b, pid, present(keys[i]), now, ref)
      } else if (had.position !== keys[i] || had.is_reference !== ref) {
        statement(db, 'UPDATE placements SET position = ?, is_reference = ? WHERE id = ?').run(present(keys[i]), ref, had.id)
      }
    })
    this.inDateOrder(parent)
    return waiting ? 'waiting' : 'written'
  }

  /** The Calendar's, a year's or a month's list in date order, its places the files leave out among them. */
  private inDateOrder(parent: string): void {
    const depth = parent === DAYS_BLOCK_ID ? 0 : this.reader.calendarDepth(parent)
    if (depth !== null && depth < 3) sortCalendar(this.db, [{ parentId: parent, depth: depth + 1 }])
  }

  /**
   * A heading written into another date, or into none: each list holding it in date order, as a load sorts it. Its
   * record comes with no list where the document's reads as before, while a month the files leave out stands after it here (#1512).
   */
  private redated(id: string, was: string, to: string): void {
    if ([1, 2, 3].every(depth => calendarOrder(depth, was) === calendarOrder(depth, to))) return
    const parents = statement(this.db, 'SELECT parent_id FROM placements WHERE block_id = ? AND parent_id IS NOT NULL', { pluck: true }).all(id) as string[]
    for (const parent of parents) this.inDateOrder(parent)
  }

  /** Every place of a list written again, in order, each keeping its id; the places the document's list leaves out after them. */
  private writeWhole(
    pid: string | null,
    target: readonly DocumentEntry[],
    byBlock: ReadonlyMap<string, { id: string; position: string; is_reference: number }>,
    now: number,
    stays: ReadonlySet<string>,
  ): null {
    const db = this.db
    const keep = new Set(target.map(e => e.b))
    const visible = new Set(this.reader.list(pid ?? DOCUMENT_ROOTS).map(e => e.b))
    for (const [b, row] of byBlock) if (visible.has(b) && !keep.has(b) && !stays.has(b)) statement(db, 'DELETE FROM placements WHERE id = ?').run(row.id)
    const left = [...byBlock].filter(([b]) => (!visible.has(b) || stays.has(b)) && !keep.has(b)).sort(([, x], [, y]) => (x.position < y.position ? -1 : 1))
    const keys = generateNKeysBetween(null, null, target.length + left.length)
    target.forEach((e, i) => {
      const had = byBlock.get(e.b)
      const ref = e.r === 1 ? 1 : 0
      if (had === undefined) statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference) VALUES (?, ?, ?, ?, ?, ?)').run(randomUUID(), e.b, pid, present(keys[i]), now, ref)
      else statement(db, 'UPDATE placements SET position = ?, is_reference = ? WHERE id = ?').run(present(keys[i]), ref, had.id)
    })
    left.forEach(([, row], i) => statement(db, 'UPDATE placements SET position = ? WHERE id = ?').run(present(keys[target.length + i]), row.id))
    this.inDateOrder(pid ?? DOCUMENT_ROOTS)
    return null
  }

  /** The Library's place, by the record's mark: at its place in the order pages were made. */
  private writeLibrary(id: string, lib: boolean): void {
    const db = this.db
    const had = statement(db, `SELECT id FROM placements WHERE block_id = ? AND parent_id = '${LIBRARY_BLOCK_ID}'`, { pluck: true }).get(id) as string | undefined
    if (lib && had === undefined) {
      statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)').run(randomUUID(), id, LIBRARY_BLOCK_ID, libraryPosition(db, id), clockNow())
    } else if (!lib && had !== undefined) {
      statement(db, 'DELETE FROM placements WHERE id = ?').run(had)
    }
  }

  /** A block in several places, its places made again in the record's order: the first writes its heading. */
  private writePlaces(id: string, places: readonly string[] | undefined): void {
    if (places === undefined) return
    const db = this.db
    const rows = statement(db, `SELECT * FROM placements WHERE block_id = ? AND parent_id IS NOT NULL AND parent_id != '${LIBRARY_BLOCK_ID}' ORDER BY rowid`).all(id) as Array<
      Record<string, unknown> & { parent_id: string }
    >
    // Placed alike, in another order the document leaves out.
    const now = this.reader.places(id)
    if (Array.isArray(now) && same(now, places)) return
    const order = new Map(places.map((p, i) => [p, i]))
    const sorted = [...rows].sort((a, b) => (order.get(a.parent_id) ?? places.length) - (order.get(b.parent_id) ?? places.length))
    for (const r of rows) statement(db, 'DELETE FROM placements WHERE id = ?').run(r['id'])
    for (const r of sorted) {
      const cols = Object.keys(r)
      db.prepare(`INSERT INTO placements (${cols.join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`).run(...cols.map(c => r[c]))
    }
  }

  /**
   * A value's block written as its line, the load's own: none the document
   * keeps a record of. A take that gives such a block a row writes its record
   * before its row lands, and the index alone still reads it as a line (#1930).
   */
  private isLine(ref: string): boolean {
    return this.reader.ownLine(ref) !== null && this.side.record(ref) === null
  }

  /** A block gone for good, with its own rows, its places and its trash row, which names it by no foreign key (#2009). */
  private drop(id: string): void {
    const db = this.db
    // A definition's holders' fields first, as a load of the files reads them: the delete is no longer refused.
    if (statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?', { pluck: true }).get(id) !== undefined) fieldsOfGoneDefinitions(db, [id])
    const refs = statement(
      db,
      'SELECT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id = ? AND v.ref_block_id IS NOT NULL',
      { pluck: true },
    ).all(id) as string[]
    const lines = refs.filter(ref => this.isLine(ref))
    statement(db, 'DELETE FROM placements WHERE block_id = ?').run(id)
    statement(db, 'DELETE FROM trash WHERE block_id = ?').run(id)
    statement(db, 'DELETE FROM blocks WHERE id = ?').run(id)
    for (const ref of lines) statement(db, 'DELETE FROM blocks WHERE id = ?').run(ref)
  }
}
