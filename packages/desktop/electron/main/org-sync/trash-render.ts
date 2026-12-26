// The trash file, `.aleph/trash.org`, from the index (EA4,
// docs/plans/ea4-trash-from-the-index.md).
//
// The Trash shows the trashed blocks the index holds with a place and
// something in them (`trashShown`). An entry is one of those under none of
// the others through rows the org file leaves out (`trashEntries`): written
// at the top, newest first, as the org file writes the block where it stood,
// its rows under it. Inside an entry a block the org file writes in full (a
// clone, a tagged row the Library files) is a placement line, and so is one
// written in full earlier in the trash. A trashed definition or tag is an
// entry of its own wherever it sat, since only under Properties or Tags does
// a load read one as such, and a placement line where else it sat. Each trashed block written here
// carries when it went and every place it held outside the trash file's own
// headings, with the row before it there that a load finds again
// (`graftTrash`, `@aleph/org`).

import type { Database } from 'better-sqlite3'
import { dateOfId, dayBlockId, labelOf, monthBlockId, yearBlockId, yearOfId } from '@aleph/shared'
import {
  TAGS_BLOCK_ID,
  flattenOrgLabel,
  formatOrgTimestamp,
  formatTrashField,
  formatTrashPlace,
  formatTrashUnlinked,
  readUnlinked,
  readValueFrom,
  serializeTrash,
  type TrashNode,
  type TrashPlace,
} from '@aleph/org'
import { SerializeModel } from './serialize-data.js'
import { CANONICAL_ORDER, fieldAboveArm, rowsAboveArm } from '../services/node-places.js'
import { readIndexZone } from '../org-file-state.js'
import { statement } from '../db/statements.js'

/** A trashed block the Trash shows, and when it went. */
export interface ShownTrash {
  id: string
  at: number
}

/**
 * The trash's entries the Trash shows, newest first: held by the index, with
 * a place, and with something in them (text, a row under it, a value, a
 * tag). An empty row was never shown, and neither is an unnamed tag. A row
 * held with an entry (`trash-held.ts`) is the entry's, and shows under it.
 */
export function trashShown(db: Database): ShownTrash[] {
  return statement(
    db,
    `SELECT t.block_id AS id, t.trashed_at AS at FROM trash t JOIN blocks b ON b.id = t.block_id
        WHERE t.root_id IS NULL
          AND EXISTS (SELECT 1 FROM placements p WHERE p.block_id = t.block_id)
          AND (TRIM(b.content) != ''
            OR EXISTS (SELECT 1 FROM placements c WHERE c.parent_id = t.block_id)
            OR EXISTS (SELECT 1 FROM block_properties bp JOIN block_property_values v ON v.property_id = bp.id
                        WHERE bp.block_id = t.block_id)
            OR EXISTS (SELECT 1 FROM block_tags g WHERE g.block_id = t.block_id AND g.implied = 0))
          AND NOT (b.content = '' AND EXISTS (SELECT 1 FROM placements tp WHERE tp.block_id = t.block_id AND tp.parent_id = ?))
        ORDER BY t.trashed_at DESC, t.rowid DESC`,
  ).all(TAGS_BLOCK_ID) as ShownTrash[]
}

/**
 * Those of `shown` that are entries: under no other shown block through rows
 * `live` doesn't name, and every trashed definition or tag. A row under a
 * live one has its own place in the outline, so it is an entry of its own;
 * a definition or tag is one wherever it sat, as only under Properties or
 * Tags does a load read one as such, and restoring it restores it alone.
 * The walk up passes through a value with no row of its own to the nodes
 * whose fields hold it, as a path does (`fieldAboveArm`): a trashed holder
 * writes the value in its entry with the rows under it (backlog #2010).
 */
export function trashEntries(db: Database, shown: readonly ShownTrash[], live: (ids: string[]) => ReadonlySet<string>): ShownTrash[] {
  if (shown.length <= 1) return [...shown]
  const schema = statement(
    db,
    'SELECT value FROM json_each(?) WHERE value IN (SELECT id FROM property_definitions) ' +
      'OR value IN (SELECT block_id FROM placements WHERE parent_id = ?)',
    { pluck: true },
  )
  const isSchema = new Set(schema.all(JSON.stringify(shown.map(s => s.id)), TAGS_BLOCK_ID) as string[])
  const ids = shown.map(s => s.id)
  // Every block above the shown ones, and each one's parents: its rows'
  // parents, and the holders of a value with no row of its own.
  const above = statement(
    db,
    `WITH RECURSIVE up(id) AS (
         SELECT value FROM json_each(?)
         UNION ${rowsAboveArm('up')}
         UNION ${fieldAboveArm('up', 'bp.block_id != up.id')}
       ) SELECT id FROM up`,
    { pluck: true },
  ).all(JSON.stringify(ids)) as string[]
  const parents = new Map<string, string[]>()
  for (const r of statement(
    db,
    `WITH here(id) AS (SELECT value FROM json_each(?))
       SELECT here.id AS block_id, p.parent_id FROM here CROSS JOIN placements p ON p.block_id = here.id WHERE p.parent_id IS NOT NULL
       UNION SELECT here.id, bp.block_id FROM here CROSS JOIN block_property_values v ON v.ref_block_id = here.id
         CROSS JOIN block_properties bp ON bp.id = v.property_id
         WHERE bp.block_id != here.id AND NOT EXISTS (SELECT 1 FROM placements o WHERE o.block_id = here.id)`,
  ).all(JSON.stringify(above)) as Array<{ block_id: string; parent_id: string }>) {
    parents.set(r.block_id, [...(parents.get(r.block_id) ?? []), r.parent_id])
  }
  const isShown = new Set(ids)
  const isLive = live(above.filter(id => !isShown.has(id)))
  const nested = (id: string): boolean => {
    const seen = new Set([id])
    let level = [id]
    while (level.length > 0) {
      const next: string[] = []
      for (const x of level) {
        for (const p of parents.get(x) ?? []) {
          if (seen.has(p) || isLive.has(p)) continue
          if (isShown.has(p)) return true
          seen.add(p)
          next.push(p)
        }
      }
      level = next
    }
    return false
  }
  return shown.filter(s => isSchema.has(s.id) || !nested(s.id))
}

/** The trash file, and what it holds. */
export interface RenderedTrash {
  text: string
  /**
   * Every block it writes in full, the rows the trash holds, and each year,
   * month and day of the Calendar its places name, which a load makes again
   * where the org file leaves one out, for the rows to go back to
   * (`graftTrash`): the next open keeps them.
   */
  held: Set<string>
  /** The trash's entries it writes, each with its `:TRASHED:`. */
  trashed: Set<string>
  /** Every block the text reads: a write to one renders it again. */
  reads: Set<string>
  /**
   * Each year, month and day whose carry the text read, and what it read. A
   * link, a tag or a row elsewhere can write one, or leave it out, with no
   * write to it: the trash file renders again when one moves (backlog #1944).
   */
  dates: Map<string, boolean>
  /**
   * Each place the text names, as its parent, the trashed block and the row
   * before it there (null when none is): a write to the parent's own row
   * renders it again, and one to its list only when it puts a row between
   * the two (#1983), since the place's line names that row and no other.
   */
  places: TrashPlaceRead[]
  /** Each entry and its text, newest first: an open joins another Mac's file by them. */
  entries: Array<{ id: string; at: number; text: string }>
}

/** A place the trash file names: its parent, the trashed block there and the row before it, or null. */
type TrashPlaceRead = readonly [parent: string, block: string, after: string | null]

/** Whether the folder's files carry a block: a full render's `written`, or a save's answer (`FilesCarry`). */
export interface Carried {
  has(id: string): boolean
}

/** The trash file for the index, beside an org file that carries `mainWritten`. */
export function renderTrash(db: Database, mainWritten: Carried): RenderedTrash {
  const shown = trashShown(db)
  if (shown.length === 0) return { text: '', held: new Set(), trashed: new Set(), reads: new Set(), dates: new Map(), places: [], entries: [] }
  const zone = readIndexZone(db)
  const dates = new Map<string, boolean>()
  /** Whether the org file carries `id`, a date's answer kept (`RenderedTrash.dates`). */
  const carried = (id: string): boolean => {
    const has = mainWritten.has(id)
    if (dateOfId(id) !== null || yearOfId(id) !== null) dates.set(id, has)
    return has
  }

  const childrenOf = statement(db, 'SELECT block_id, is_reference FROM placements WHERE parent_id = ? ORDER BY position ASC, rowid ASC')
  // The values a block holds that have no place of their own: each its
  // heading in the block's Properties outline, with its rows under it
  // (docs/plans/fields-as-rows.md), where the block writes it in full.
  const valueHeadingsOf = statement(
    db,
    `SELECT DISTINCT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
        WHERE bp.block_id = ? AND v.ref_block_id IS NOT NULL AND v.ref_block_id != bp.block_id
          AND EXISTS (SELECT 1 FROM blocks b WHERE b.id = v.ref_block_id)
          AND NOT EXISTS (SELECT 1 FROM placements p WHERE p.block_id = v.ref_block_id)
        ORDER BY v.ref_block_id`,
    { pluck: true },
  )
  const isTag = statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?', { pluck: true })
  const isDefinition = statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?', { pluck: true })
  const schema = new Map<string, boolean>()
  const isSchema = (id: string): boolean => {
    let s = schema.get(id)
    if (s === undefined) {
      s = isTag.get(id, TAGS_BLOCK_ID) !== undefined || isDefinition.get(id) !== undefined
      schema.set(id, s)
    }
    return s
  }

  // A block with a place that isn't a reference: reached by reference, it is
  // a link line there, and its heading goes to its own place, as the org file
  // writes it (#1815). One held only by reference is written in full there.
  const hasOwnPlace = statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id IS NOT NULL AND COALESCE(is_reference, 0) = 0 LIMIT 1', { pluck: true })
  const full = new Set<string>()
  const links = new Set<string>()
  /** Each block written in full, with what it sits under in the file. */
  const nodes: TrashNode[] = []
  const walk = (blockId: string, parentId: string, as: TrashNode['as'], path: Set<string>): TrashNode => {
    full.add(blockId)
    const node: TrashNode = { blockId, parentId, asLink: false, as, marks: [], children: [] }
    nodes.push(node)
    path.add(blockId)
    for (const value of valueHeadingsOf.all(blockId) as string[]) {
      // Written under a live holder, or under another one here: its line names it.
      if (mainWritten.has(value) || full.has(value)) continue
      node.children.push(walk(value, blockId, 'value', path))
    }
    for (const c of childrenOf.all(blockId) as Array<{ block_id: string; is_reference: number | null }>) {
      const byReference = c.is_reference === 1 && hasOwnPlace.get(c.block_id) !== undefined
      if (carried(c.block_id) || full.has(c.block_id) || path.has(c.block_id) || isSchema(c.block_id) || byReference) {
        links.add(c.block_id)
        node.children.push({ blockId: c.block_id, parentId: blockId, asLink: true, as: 'block', marks: [], children: [] })
      } else {
        node.children.push(walk(c.block_id, blockId, 'block', path))
      }
    }
    path.delete(blockId)
    return node
  }

  // An entry's places in the canonical order, its home first: the Library
  // for a tagged row, where the org file writes its heading. In the order
  // they were made, a row typed on a day and tagged there wrote the day
  // first, and a load, which makes the Library's place first, wrote the
  // Library first: the file changed at its first load (2026-11-15).
  const placesOf = statement(db, `SELECT parent_id, is_reference FROM placements WHERE block_id = ? AND parent_id IS NOT NULL ORDER BY ${CANONICAL_ORDER}`)
  const roots: Array<{ node: TrashNode; at: number }> = []
  const asRoot = (s: ShownTrash) => {
    const home =
      (placesOf.all(s.id) as Array<{ parent_id: string; is_reference: number | null }>).find(p => p.is_reference !== 1)?.parent_id ??
      ''
    const as = isTag.get(s.id, TAGS_BLOCK_ID) !== undefined ? 'tag' : isDefinition.get(s.id) !== undefined ? 'definition' : 'block'
    roots.push({ node: walk(s.id, home, as, new Set()), at: s.at })
  }
  for (const s of trashEntries(db, shown, ids => new Set(ids.filter(id => mainWritten.has(id))))) asRoot(s)
  // A shown block no entry reached, which only a loop of places makes.
  for (const s of shown) if (!full.has(s.id)) asRoot(s)

  const fullIds = JSON.stringify([...full])
  const trashRows = statement(db, 'SELECT block_id, trashed_at, unlinked, value_from FROM trash WHERE root_id IS NULL AND block_id IN (SELECT value FROM json_each(?))')
    .all(fullIds) as Array<{ block_id: string; trashed_at: number; unlinked: string | null; value_from: string | null }>
  const trashedAt = new Map(trashRows.map(r => [r.block_id, r.trashed_at]))
  // What its going changed (docs/plans/restore-puts-links-back.md): lines after its places.
  const records = new Map(trashRows.map(r => [r.block_id, recordLines(r.unlinked, r.value_from)]))
  const reads = new Set<string>([...full, ...links])
  const placesRead: TrashPlaceRead[] = []
  // The years, months and days the places name: one the org file leaves out, a load makes again. Named
  // whatever the org file holds, so a save that leaves the trash file as it was still finds them held.
  const dated = new Set<string>()
  const labelById = (() => {
    const row = statement(db, 'SELECT content, kind FROM blocks WHERE id = ?')
    return (id: string): string => {
      const r = row.get(id) as { content: string; kind: string | null } | undefined
      if (r === undefined) return ''
      return labelOf(r.content, r.kind, flattenOrgLabel)
    }
  })()
  const placeOf = statement(db, 'SELECT position, rowid FROM placements WHERE block_id = ? AND parent_id = ?')
  const BACK = 16
  const rowsBefore = statement(
    db,
    'SELECT block_id AS id, position, rowid FROM placements WHERE parent_id = @parent AND (position, rowid) < (@position, @rowid) ' +
      `ORDER BY position DESC, rowid DESC LIMIT ${BACK}`,
  )
  // The row before `blockId` under `parentId` that a load finds there again:
  // one the org file writes, or a trashed block this file puts back there.
  // Read back from it a few rows at a time: a tagged row's place is in the
  // Library, which holds every tagged row.
  const rowBefore = (blockId: string, parentId: string): string | null => {
    let from = placeOf.get(blockId, parentId) as { position: string; rowid: number } | undefined
    while (from !== undefined) {
      const rows = rowsBefore.all({ parent: parentId, position: from.position, rowid: from.rowid }) as Array<{
        id: string
        position: string
        rowid: number
      }>
      for (const r of rows) {
        if (carried(r.id) || trashedAt.has(r.id)) return r.id
        // A row the files leave out, read past: an empty day written once
        // a row lands in it names another row before, so a write under it
        // renders the trash again.
        reads.add(r.id)
      }
      from = rows.length < BACK ? undefined : rows[rows.length - 1]
    }
    return null
  }
  for (const node of nodes) {
    const at = trashedAt.get(node.blockId)
    if (at === undefined) continue
    const places: TrashPlace[] = []
    for (const p of placesOf.all(node.blockId) as Array<{ parent_id: string; is_reference: number | null }>) {
      // A place inside the trash file is a heading in it.
      if (full.has(p.parent_id)) continue
      places.push({ parentId: p.parent_id, afterId: rowBefore(node.blockId, p.parent_id), reference: p.is_reference === 1 })
    }
    // An entry's home first: where its heading goes back.
    const home = places.findIndex(p => p.parentId === node.parentId && !p.reference)
    if (home > 0) places.unshift(...places.splice(home, 1))
    node.marks.push(`:TRASHED: ${formatOrgTimestamp(at, zone)}`)
    places.forEach((p, i) => {
      // The first place is where a load puts the heading, the block's own
      // place, as the org file writes a block whose only place is a
      // reference (a pill row that held rows): no mark, so a load writes
      // the line back as it reads it.
      const place = i === 0 && p.reference ? { ...p, reference: false } : p
      node.marks.push(`:TRASHED_FROM${i === 0 ? '' : '+'}: ${formatTrashPlace(place, labelById)}`)
      // The parent is read as a place: its label, and its list between the row before and the block.
      placesRead.push([p.parentId, node.blockId, p.afterId])
      if (p.afterId !== null) reads.add(p.afterId)
      for (const id of calendarChain(p.parentId)) dated.add(id)
    })
    node.marks.push(...(records.get(node.blockId) ?? []))
  }

  // The rows' data: the blocks written in full, the placement lines' blocks
  // for their labels, and the values the rows hold, for the lines that
  // write a value whole.
  const values = statement(
    db,
    'SELECT DISTINCT v.ref_block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id ' +
      'WHERE bp.block_id IN (SELECT value FROM json_each(?)) AND v.ref_block_id IS NOT NULL',
    { pluck: true },
  ).all(fullIds) as string[]
  for (const v of values) reads.add(v)
  const model = SerializeModel.loadScope(db, [...full, ...links, ...values])
  for (const id of model.definitionsNamedBy(full)) reads.add(id)
  for (const { node } of roots) {
    if (node.as === 'definition') {
      const def = model.trashedDefinitions.get(node.blockId)
      if (def !== undefined) node.definition = def
      else node.as = 'block'
    }
    if (node.as === 'tag') for (const id of tagSettingsNames(db, node.blockId)) reads.add(id)
  }

  const entries = roots.map(({ node, at }) => ({ id: node.blockId, at, text: serializeTrash(model.data, [node]) }))
  return {
    text: entries.map(e => e.text).join(''),
    held: new Set([...full, ...dated]),
    trashed: new Set(trashedAt.keys()),
    reads,
    dates,
    places: placesRead,
    entries,
  }
}

/**
 * The drawer lines of an entry's records: the row and the field a value
 * left, then what a Delete everywhere made plain. Their links carry no
 * label, so nothing they name is read.
 */
function recordLines(unlinked: string | null, valueFrom: string | null): string[] {
  const from = readValueFrom(valueFrom)
  const plain = readUnlinked(unlinked)
  return [...(from === null ? [] : [formatTrashField(from)]), ...(plain === null ? [] : formatTrashUnlinked(plain))]
}

/** A place's year, month and day, by their dates' ids, when it is one of the Calendar's; none otherwise. */
function calendarChain(id: string): string[] {
  const date = dateOfId(id)
  if (date === null) return []
  const { y, m, d } = date
  return d === null ? [yearBlockId(y), monthBlockId(y, m)] : [yearBlockId(y), monthBlockId(y, m), dayBlockId(y, m, d)]
}

/** The blocks a tag's own settings name: what it extends, its child tag, its task field and options. */
function tagSettingsNames(db: Database, tagId: string): string[] {
  return statement(
    db,
    'SELECT parent_id FROM tag_extends WHERE tag_id = @id ' +
      'UNION SELECT child_id FROM tag_children WHERE tag_id = @id ' +
      'UNION SELECT field_id FROM tag_tasks WHERE tag_id = @id AND field_id IS NOT NULL ' +
      'UNION SELECT done_id FROM tag_tasks WHERE tag_id = @id AND done_id IS NOT NULL ' +
      'UNION SELECT todo_id FROM tag_tasks WHERE tag_id = @id AND todo_id IS NOT NULL',
    { pluck: true },
  ).all({ id: tagId }) as string[]
}
