// A node's versions, and Restore (H2, docs/plans/history.md).
//
// Restore stays inside the page (the author's answer, 2026-10-08): "reverts
// must have their effects contained to the reverted row … added rows stay,
// removed since come back. But nothing on other rows can change, even if it
// means duplicating nodes." So, walking the page as the version held it:
//
//   - a row only this page holds takes back the version's text, note, tags
//     and fields, and its place and order under its parent;
//   - a row removed since comes back where it was: out of the trash, or made
//     again from the version, with its id;
//   - a row that also lives elsewhere (a clone, a row moved to another page,
//     a node a field outside points at) is never touched: when the version
//     held it otherwise, a copy of the version's row and everything under it
//     takes its place here, and the node elsewhere stays exactly as it is;
//   - a row added since stays, after the row it follows now.
//
// Everything it writes is the rows of the blocks it touched and the child
// lists of the page's parents it reordered, read before and after into a
// receipt: undo writes the one back, redo the other.

import { randomUUID } from 'node:crypto'
import { newBlockId, parseViewLayout, parseViewWhere, present, now as clockNow } from '@aleph/shared'
import type { Database } from 'better-sqlite3'
import { indexToKey } from '@aleph/org'
import {
  LIBRARY_BLOCK_ID,
  type BlockView,
  type NodeVersion,
  type RestoreReceipt,
  type RowSnapshot,
  type ViewSortKey,
} from '@aleph/shared'
import type { Ctx } from '../services/context.js'
import { readShowFields, storedCardPicture, writeViewRow, type ViewRow } from '../services/views.js'
import { reconcileLibraryFilingOf, reconcileSubtree, sortLibrary, valueTargets } from '../services/library-filing.js'
import { ownFieldsBelowArm, rowsBelowArm } from '../services/node-places.js'
import { notifyGraphChanged } from '../ipc/graph-changed.js'
import { statement } from '../db/statements.js'
import { settleCalendarTagsOf } from '../services/calendar-tags.js'
import { placeholders, quoteIdent } from '../db/sql.js'

/**
 * Live blocks under `rootId`, itself included: through every row, and
 * through a field to a value that lives there (`node-places.ts`).
 */
export function subtreeIds(db: Database, rootId: string): Set<string> {
  const live = (id: string) => `${id} NOT IN (SELECT block_id FROM trash)`
  const rows = db
    .prepare(
      `WITH RECURSIVE sub(id) AS (
         SELECT ?
         UNION ${rowsBelowArm('sub', live('p.block_id'))}
         UNION ${ownFieldsBelowArm('sub', live('v.ref_block_id'))}
       )
       SELECT id FROM sub`,
    )
    .pluck()
    .all(rootId) as string[]
  return new Set(rows)
}

/** `blockId`'s versions, newest first, with what each changed under it as it is now. */
export async function nodeVersions(ctx: Ctx, blockId: string): Promise<NodeVersion[]> {
  if (ctx.history === undefined) return []
  // The edit just made is a version before the list is read.
  await ctx.settleVersion?.()
  const entries = await ctx.history.versionsOf(blockId)
  const under = subtreeIds(ctx.db, blockId)
  under.delete(blockId)
  return entries.map(e => ({
    commit: e.commit,
    at: e.at,
    writer: e.writer,
    first: e.blocks === null,
    self: e.blocks === null || e.blocks.includes(blockId),
    changed: e.blocks === null ? 0 : e.blocks.filter(b => under.has(b)).length,
  }))
}

// --- rows ------------------------------------------------------------------

const ids = (list: Iterable<string>) => JSON.stringify([...list])
const IN = 'IN (SELECT value FROM json_each(?))'

/** The per-block tables, in the order they are written back: a built row's line too (docs/plans/built-text.md, D7). */
const BLOCK_TABLES = ['block_tags', 'block_properties', 'block_search_queries', 'block_trails', 'block_hidden_fields', 'block_template_declines', 'block_views', 'built_rows', 'trash'] as const

function snapshot(db: Database, blocks: Iterable<string>, parents: Iterable<string>): RowSnapshot {
  const b = ids(blocks)
  const p = ids(parents)
  const all = (sql: string, arg: string) => db.prepare(sql).all(arg) as Array<Record<string, unknown>>
  const snap: RowSnapshot = {
    blocks: all(`SELECT * FROM blocks WHERE id ${IN}`, b),
    placements: all(`SELECT * FROM placements WHERE parent_id ${IN}`, p),
    block_property_values: all(
      `SELECT v.* FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id WHERE bp.block_id ${IN}`,
      b,
    ),
  }
  for (const t of BLOCK_TABLES) snap[t] = all(`SELECT * FROM ${t} WHERE block_id ${IN}`, b)
  return snap
}

function insertRows(db: Database, table: string, rows: Array<Record<string, unknown>>): void {
  for (const row of rows) {
    const cols = Object.keys(row)
    statement(db, `INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders(cols.length)})`).run(
      ...cols.map(c => row[c] as never),
    )
  }
}

/** Write `snap` back over the rows of `blocks` and the child lists of `parents`. */
function applySnapshot(db: Database, blocks: readonly string[], parents: readonly string[], snap: RowSnapshot): void {
  const b = ids(blocks)
  const p = ids(parents)
  db.transaction(() => {
    db.prepare(`DELETE FROM placements WHERE parent_id ${IN}`).run(p)
    db.prepare(
      `DELETE FROM block_property_values WHERE property_id IN (SELECT id FROM block_properties WHERE block_id ${IN})`,
    ).run(b)
    for (const t of BLOCK_TABLES) statement(db, `DELETE FROM ${t} WHERE block_id ${IN}`).run(b)
    // A block's row is updated in place: deleting it would take its places
    // outside the page with it.
    const kept = new Set<string>()
    for (const row of snap['blocks'] ?? []) {
      const cols = Object.keys(row)
      statement(db, `INSERT INTO blocks (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders(cols.length)})
         ON CONFLICT(id) DO UPDATE SET ${cols.filter(c => c !== 'id').map(c => `${quoteIdent(c)} = excluded.${quoteIdent(c)}`).join(', ')}`).run(...cols.map(c => row[c] as never))
      kept.add(row['id'] as string)
    }
    // What the snapshot doesn't hold was made since: only the page holds it.
    for (const id of blocks) if (!kept.has(id)) statement(db, 'DELETE FROM blocks WHERE id = ?').run(id)
    insertRows(db, 'placements', snap['placements'] ?? [])
    for (const t of BLOCK_TABLES) insertRows(db, t, snap[t] ?? [])
    insertRows(db, 'block_property_values', snap['block_property_values'] ?? [])
  })()
}

/** A block's own rows as one comparable string: text, fields, tags, query, a trail's question. */
function ownSignature(db: Database, id: string): string | null {
  const block = db
    .prepare(
      `SELECT content, type, kind, template_tag, template_source_id, note, task_state, closed_at, planning, last_repeat, code_header, aliases, icon, cover
       FROM blocks WHERE id = ?`,
    )
    .get(id)
  if (block === undefined) return null
  const tags = db.prepare('SELECT tag FROM block_tags WHERE block_id = ? AND implied = 0 ORDER BY tag').pluck().all(id)
  const props = db
    .prepare(
      `SELECT bp.key, bp.value, bp.source, bp.property_id,
              (SELECT json_group_array(json_array(v.value, v.ref_block_id, v.position))
                 FROM (SELECT * FROM block_property_values WHERE property_id = bp.id ORDER BY position) v) AS vals
       FROM block_properties bp WHERE bp.block_id = ? ORDER BY bp.key`,
    )
    .all(id)
  const query = db.prepare('SELECT query_json FROM block_search_queries WHERE block_id = ?').pluck().get(id) ?? null
  const trail = db.prepare('SELECT from_id, from_label, to_id, to_label FROM block_trails WHERE block_id = ?').raw().get(id) ?? null
  const hidden = db.prepare('SELECT property_id FROM block_hidden_fields WHERE block_id = ? ORDER BY property_id').pluck().all(id)
  const declined = db.prepare('SELECT source_id FROM block_template_declines WHERE block_id = ? ORDER BY source_id').pluck().all(id)
  const view = db
    .prepare('SELECT sort_by, sort_property_id, sort_desc, group_property_id, hide_done, show_fields, show_path, where_query, layout, card_picture, card_picture_property_id, numbered FROM block_views WHERE block_id = ?')
    .get(id) ?? null
  return JSON.stringify([block, tags, props, query, hidden, view, trail, declined])
}

/** A stored layout as a view's field: none for the outline. */
function layoutField(text: string | null): Pick<BlockView, 'layout'> {
  const layout = parseViewLayout(text)
  return layout === null ? {} : { layout }
}

interface Child {
  id: string
  isReference: boolean
}

function childrenOf(db: Database, parent: string, live: boolean): Child[] {
  const rows = db
    .prepare(
      `SELECT block_id, is_reference FROM placements WHERE parent_id = ?
       ${live ? 'AND block_id NOT IN (SELECT block_id FROM trash)' : ''}
       ORDER BY position`,
    )
    .all(parent) as Array<{ block_id: string; is_reference: number }>
  return rows.map(r => ({ id: r.block_id, isReference: r.is_reference !== 0 }))
}

// --- Restore -----------------------------------------------------------------

/**
 * Restore `pageId`'s page from the version in `version` (a clean scratch
 * index of it) into the live index, inside the page. Returns the receipt.
 */
export function restoreVersion(ctx: Ctx, version: Database, pageId: string): RestoreReceipt {
  const live = ctx.db
  const now = clockNow()
  const page = subtreeIds(live, pageId)

  const exists = (id: string) => live.prepare('SELECT 1 FROM blocks WHERE id = ?').get(id) !== undefined
  const trashed = (id: string) => live.prepare('SELECT 1 FROM trash WHERE block_id = ?').get(id) !== undefined
  /** Lives elsewhere: a place outside the page (the Library aside), or a field outside pointing at it. */
  const shared = (id: string) => {
    const parents = live.prepare('SELECT parent_id FROM placements WHERE block_id = ?').pluck().all(id) as Array<string | null>
    if (parents.some(p => p !== null && p !== LIBRARY_BLOCK_ID && !page.has(p))) return true
    const holders = live
      .prepare(
        `SELECT bp.block_id FROM block_property_values v JOIN block_properties bp ON bp.id = v.property_id
         WHERE v.ref_block_id = ?`,
      )
      .pluck()
      .all(id) as string[]
    return holders.some(h => !page.has(h))
  }
  /** The version's subtree and the live one are the same, row for row. */
  const sameSubtree = (id: string, seen = new Set<string>()): boolean => {
    if (seen.has(id)) return true
    seen.add(id)
    if (ownSignature(version, id) !== ownSignature(live, id)) return false
    const v = childrenOf(version, id, false)
    const l = childrenOf(live, id, true)
    if (v.length !== l.length || v.some((c, i) => c.id !== present(l[i]).id)) return false
    return v.every(c => sameSubtree(c.id, seen))
  }

  // The plan: whose own rows to write, which to copy, and every child list.
  const writeOwn = new Set<string>()
  const untrash = new Set<string>()
  const copies = new Map<string, string>()
  const lists = new Map<string, Child[]>()
  const claimed = new Set<string>()
  /** `parent>child` placements a copy took the place of. */
  const replaced = new Set<string>()
  let copied = 0

  /** A copy of the version's `from` and everything under it, under fresh ids. */
  const copySubtree = (from: string, seen = new Set<string>()): string => {
    const fresh = newBlockId()
    copies.set(fresh, from)
    copied += 1
    if (seen.has(from)) return fresh
    seen.add(from)
    const kids = childrenOf(version, from, false)
    lists.set(
      fresh,
      kids.map(k => ({ id: k.isReference ? k.id : copySubtree(k.id, seen), isReference: k.isReference })),
    )
    return fresh
  }

  const walk = (parent: string, seen = new Set<string>()) => {
    if (seen.has(parent)) return
    seen.add(parent)
    const result: Child[] = []
    for (const v of childrenOf(version, parent, false)) {
      const c = v.id
      if (v.isReference) {
        // A reference shows a node held elsewhere: the placement comes back
        // while the node is there to show.
        if (exists(c) && !trashed(c)) result.push(v)
        continue
      }
      const placedHere = childrenOf(live, parent, true).some(k => k.id === c)
      if (exists(c) && !trashed(c) && shared(c)) {
        // Lives elsewhere: left as it is, here as it was, or a copy of the version's.
        if (placedHere && sameSubtree(c)) result.push(v)
        else {
          result.push({ id: copySubtree(c), isReference: false })
          replaced.add(`${parent}>${c}`)
        }
        continue
      }
      if (exists(c) && trashed(c)) {
        // Its places outside the page would come back with it: a copy instead.
        const outside = (statement(live, 'SELECT parent_id FROM placements WHERE block_id = ?', { pluck: true }).all(c) as Array<
          string | null
        >).some(p => p !== null && p !== LIBRARY_BLOCK_ID && p !== parent && !page.has(p))
        if (outside) {
          result.push({ id: copySubtree(c), isReference: false })
          continue
        }
        untrash.add(c)
      }
      // Trashed and gone from the index since (the next open drops a
      // trashed block's rows, and keeps it on the trash list for the Trash
      // view, TV1): it comes back out of the trash, its rows the version's.
      if (!exists(c) && trashed(c)) untrash.add(c)
      if (ownSignature(version, c) !== ownSignature(live, c) || untrash.has(c)) writeOwn.add(c)
      claimed.add(c)
      result.push(v)
      walk(c, seen)
    }
    lists.set(parent, result)
  }

  if (ownSignature(version, pageId) !== ownSignature(live, pageId)) writeOwn.add(pageId)
  walk(pageId)

  // Rows added since stay, after the row they follow now; a row moved back
  // to where it was leaves the page parent it moved to.
  const pageParents = new Set<string>(lists.keys())
  for (const c of claimed) {
    for (const p of statement(live, 'SELECT parent_id FROM placements WHERE block_id = ?', { pluck: true }).all(c) as string[]) {
      if (page.has(p)) pageParents.add(p)
    }
  }
  const finalLists = new Map<string, Child[]>()
  for (const parent of pageParents) {
    if (copies.has(parent)) {
      finalLists.set(parent, lists.get(parent) ?? [])
      continue
    }
    const fromVersion = lists.get(parent) ?? []
    const inVersion = new Set(fromVersion.map(c => c.id))
    const out = [...fromVersion]
    let after = -1
    for (const k of childrenOf(live, parent, true)) {
      const at = out.findIndex(c => c.id === k.id)
      if (at >= 0) {
        after = at
        continue
      }
      if (claimed.has(k.id) && !inVersion.has(k.id)) continue
      if (replaced.has(`${parent}>${k.id}`)) continue
      out.splice(after + 1, 0, k)
      after += 1
    }
    const current = childrenOf(live, parent, true)
    const same = current.length === out.length && current.every((c, i) => c.id === present(out[i]).id)
    if (!same) finalLists.set(parent, out)
  }

  const blocks = new Set<string>([...writeOwn, ...untrash, ...copies.keys()])
  const parents = [...finalLists.keys()]
  const before = snapshot(live, blocks, parents)
  // The nodes the page's fields named before: a field holding a node with a
  // row files it (docs/plans/exact-clones.md, revised 2026-11-19).
  const namedBefore = valueTargets(live, [...blocks])

  live.transaction(() => {
    for (const id of untrash) statement(live, 'DELETE FROM trash WHERE block_id = ?').run(id)
    for (const id of writeOwn) copyOwnRows(version, live, id, id, now)
    for (const [fresh, from] of copies) copyOwnRows(version, live, from, fresh, now)
    for (const [parent, list] of finalLists) {
      const existing = new Map(
        (statement(live, 'SELECT block_id, id FROM placements WHERE parent_id = ?').all(parent) as Array<{ block_id: string; id: string }>).map(
          r => [r.block_id, r.id],
        ),
      )
      // Trashed rows keep their placement, so a restore from the trash still finds it.
      statement(live, 'DELETE FROM placements WHERE parent_id = ? AND block_id NOT IN (SELECT block_id FROM trash)').run(parent)
      list.forEach((c, i) => {
        statement(live, `INSERT INTO placements (id, block_id, parent_id, position, created_at, is_reference)
             VALUES (?, ?, ?, ?, ?, ?)
             ON CONFLICT(block_id, parent_id) DO UPDATE SET position = excluded.position`)
          .run(existing.get(c.id) ?? randomUUID(), c.id, parent, indexToKey(i), now, c.isReference ? 1 : 0)
      })
    }
    // The Library keeps its pages in the order they were made (EA12).
    if (finalLists.has(LIBRARY_BLOCK_ID)) sortLibrary(live)
  })()

  const after = snapshot(live, blocks, parents)
  // The Library files what the page's rows hold now, and what they held.
  reconcileSubtree(ctx, pageId)
  reconcileLibraryFilingOf(ctx, namedBefore)
  ctx.requestOrgSync()
  notifyGraphChanged()
  return {
    blocks: [...blocks],
    parents,
    before,
    after,
    restored: writeOwn.size,
    copied,
  }
}

/** Undo or redo a Restore: write the receipt's rows back. */
export function applyRestoreReceipt(ctx: Ctx, receipt: RestoreReceipt, side: 'before' | 'after'): void {
  const namedBefore = valueTargets(ctx.db, receipt.blocks)
  applySnapshot(ctx.db, receipt.blocks, receipt.parents, receipt[side])
  for (const parent of receipt.parents) reconcileSubtree(ctx, parent)
  reconcileLibraryFilingOf(ctx, namedBefore)
  ctx.requestOrgSync()
  notifyGraphChanged()
}

/** `from`'s own rows in the version, written onto `to` in the live index. */
function copyOwnRows(version: Database, live: Database, from: string, to: string, now: number): void {
  const block = version.prepare('SELECT * FROM blocks WHERE id = ?').get(from) as Record<string, unknown> | undefined
  if (block === undefined) return
  const isNew = live.prepare('SELECT 1 FROM blocks WHERE id = ?').get(to) === undefined
  const row = { ...block, id: to, updated_at: now, ...(isNew && from !== to ? { created_at: now } : {}) }
  const cols = Object.keys(row)
  live
    .prepare(
      `INSERT INTO blocks (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders(cols.length)})
       ON CONFLICT(id) DO UPDATE SET ${cols.filter(c => c !== 'id' && c !== 'created_at').map(c => `${quoteIdent(c)} = excluded.${quoteIdent(c)}`).join(', ')}`,
    )
    .run(...cols.map(c => (row as Record<string, unknown>)[c] as never))

  // Its own tags, as the version's file wrote them. One its Calendar level
  // gives stands by the setting, whatever the version held (`services/calendar-tags.ts`).
  live.prepare('DELETE FROM block_tags WHERE block_id = ? AND implied = 0').run(to)
  for (const t of statement(version, 'SELECT * FROM block_tags WHERE block_id = ? AND implied = 0').all(from) as Array<Record<string, unknown>>) {
    const own = statement(live, 'UPDATE block_tags SET implied = 0, created_at = ? WHERE block_id = ? AND tag = ? AND implied = 1').run(t['created_at'], to, t['tag']).changes > 0
    if (!own) statement(live, 'INSERT OR IGNORE INTO block_tags (block_id, tag, created_at) VALUES (?, ?, ?)').run(to, t['tag'], t['created_at'])
  }
  settleCalendarTagsOf(live, [to])

  const definition = (id: unknown) =>
    id === null || live.prepare('SELECT 1 FROM property_definitions WHERE id = ?').get(id) !== undefined
  live.prepare('DELETE FROM block_properties WHERE block_id = ?').run(to)
  for (const p of statement(version, 'SELECT * FROM block_properties WHERE block_id = ?').all(from) as Array<Record<string, unknown>>) {
    // A field whose definition is gone since has nothing to bind to.
    if (!definition(p['property_id'])) continue
    const propId = from === to ? (p['id'] as string) : randomUUID()
    statement(live, `INSERT INTO block_properties (id, block_id, key, value, source, property_id, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(propId, to, p['key'], p['value'], p['source'], (p['property_id']) ?? null, p['created_at'], now)
    for (const v of statement(version, 'SELECT * FROM block_property_values WHERE property_id = ? ORDER BY position')
      .all(p['id']) as Array<Record<string, unknown>>) {
      const ref = v['ref_block_id'] as string | null
      const refLive = ref !== null && statement(live, 'SELECT 1 FROM blocks WHERE id = ?').get(ref) !== undefined ? ref : null
      statement(live, `INSERT INTO block_property_values (id, property_id, value, ref_block_id, position, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`)
        .run(from === to ? (v['id']) : randomUUID(), propId, v['value'], refLive, v['position'], v['created_at'], now)
    }
  }

  live.prepare('DELETE FROM block_search_queries WHERE block_id = ?').run(to)
  const q = version.prepare('SELECT query_json FROM block_search_queries WHERE block_id = ?').pluck().get(from) as string | undefined
  if (q !== undefined) live.prepare('INSERT INTO block_search_queries (block_id, query_json, updated_at) VALUES (?, ?, ?)').run(to, q, now)

  live.prepare('DELETE FROM block_trails WHERE block_id = ?').run(to)
  const t = version.prepare('SELECT from_id, from_label, to_id, to_label FROM block_trails WHERE block_id = ?').get(from) as
    | { from_id: string | null; from_label: string; to_id: string | null; to_label: string }
    | undefined
  if (t !== undefined) {
    live
      .prepare('INSERT INTO block_trails (block_id, from_id, from_label, to_id, to_label, updated_at) VALUES (?, ?, ?, ?, ?, ?)')
      .run(to, t.from_id, t.from_label, t.to_id, t.to_label, now)
  }

  live.prepare('DELETE FROM block_hidden_fields WHERE block_id = ?').run(to)
  for (const h of statement(version, 'SELECT property_id FROM block_hidden_fields WHERE block_id = ?', { pluck: true }).all(from) as string[]) {
    if (definition(h)) statement(live, 'INSERT INTO block_hidden_fields (block_id, property_id, created_at) VALUES (?, ?, ?)').run(to, h, now)
  }
  // The Template rows taken out of it, each while its row is in the index
  // (docs/plans/template-rows-you-delete.md).
  live.prepare('DELETE FROM block_template_declines WHERE block_id = ?').run(to)
  for (const s of statement(version, 'SELECT source_id FROM block_template_declines WHERE block_id = ? ORDER BY created_at, rowid', { pluck: true }).all(from) as string[]) {
    statement(live, 'INSERT OR IGNORE INTO block_template_declines (block_id, source_id, created_at) SELECT ?, ?, ? WHERE EXISTS (SELECT 1 FROM blocks WHERE id = ?)')
      .run(to, s, now, s)
  }

  // The list's view (V1); a field gone since is left out of it.
  const view = version
    .prepare('SELECT sort_by, sort_property_id, sort_desc, group_property_id, hide_done, show_fields, show_path, where_query, layout, card_picture, card_picture_property_id, numbered FROM block_views WHERE block_id = ?')
    .get(from) as Omit<ViewRow, 'block_id'> | undefined
  let restored: BlockView | null = null
  if (view !== undefined) {
    const sortGone = view.sort_property_id !== null && !definition(view.sort_property_id)
    const by = (sortGone ? null : view.sort_by) as ViewSortKey | null
    restored = {
      sort: by === null || (by === 'field' && view.sort_property_id === null) ? null : { by, propertyId: by === 'field' ? view.sort_property_id : null, desc: view.sort_desc === 1 },
      groupPropertyId: view.group_property_id !== null && definition(view.group_property_id) ? view.group_property_id : null,
      hideDone: view.hide_done === 1,
      showFields: readShowFields(view.show_fields)?.filter(definition) ?? null,
      showPath: view.show_path === 1,
      where: parseViewWhere(view.where_query),
      ...layoutField(view.layout),
      ...storedCardPicture(view.card_picture, view.card_picture_property_id !== null && definition(view.card_picture_property_id) ? view.card_picture_property_id : null),
      ...(view.numbered === 1 ? { numbered: true } : {}),
    }
  }
  writeViewRow(live, to, restored, now)
}
