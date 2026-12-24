// Turning an ad-hoc key into a property.
//
// An ad-hoc key is a drawer key on a block that no definition's name slugs
// to — typically written in Emacs, or left behind by a definition deleted
// since. It is written back verbatim and has no settings, no picker, no
// place in a tag's Fields. Until 2026-09-24 nothing in the app could turn
// one into a property: the key rendered as inert text.
// docs/plans/tag-property-creation.md, stage S5, flow F5.
//
// The definition is named after the key exactly. On the next save the
// drawer key is written as the definition's slug, so a key like `:Mood:`
// becomes `:mood:` — a one-time diff, pinned by the round-trip test.

import type { PromotedAdhocKey, PropertyDefinition } from '@aleph/shared'
import { resolveDrawerKey, slugifyPropertyName } from '@aleph/org'
import { createPropertyDefinition, findOrCreatePropertyDefinition } from './property-definitions.js'
import { AppError, type Ctx } from './context.js'
import { statement } from '../db/statements.js'
import { moveFieldValues } from './tag-fields.js'
import { now as clockNow } from '@aleph/shared/clock'

export function promoteAdhocKey(ctx: Ctx, rawKey: string): PromotedAdhocKey {
  const { db } = ctx
  const key = rawKey.trim()
  if (key === '') throw AppError.invalidInput('An empty key cannot become a property.')
  const rows = db
    .prepare('SELECT id, block_id FROM block_properties WHERE key = ? AND property_id IS NULL')
    .all(key) as Array<{ id: string; block_id: string }>
  if (rows.length === 0) throw AppError.invalidInput(`No ad-hoc key "${key}".`)

  const now = clockNow()
  const existed =
    db
      .prepare(
        'SELECT EXISTS(SELECT 1 FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id ' +
          'WHERE b.content = ? AND pd.id NOT IN (SELECT block_id FROM trash))',
      )
      .pluck()
      .get(key) === 1
  // C5: a new property starts as Text; its Type row is one click away.
  const definitionId = findOrCreatePropertyDefinition(db, key, now, 'free')

  const relinkedRowIds: string[] = []
  const movedValues: PromotedAdhocKey['movedValues'] = []
  const rowFor = db.prepare('SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?').pluck()
  const valuesOf = db.prepare(
    'SELECT id, position FROM block_property_values WHERE property_id = ? ORDER BY position',
  )
  const lastPosition = db
    .prepare('SELECT COALESCE(MAX(position), -1) FROM block_property_values WHERE property_id = ?')
    .pluck()
  const moveValue = db.prepare('UPDATE block_property_values SET property_id = ?, position = ? WHERE id = ?')
  const relink = db.prepare('UPDATE block_properties SET property_id = ?, updated_at = ? WHERE id = ?')
  // A field that holds a value is shown (P3): a mark that hid it goes.
  const unhide = db.prepare('DELETE FROM block_hidden_fields WHERE block_id = ? AND property_id = ?')
  for (const row of rows) {
    const existing = rowFor.get(row.block_id, definitionId) as string | undefined
    if (existing === undefined) {
      relink.run(definitionId, now, row.id)
      unhide.run(row.block_id, definitionId)
      relinkedRowIds.push(row.id)
    } else {
      // The block already has a row for this definition: one row per
      // (block, property), so the values join it. The emptied ad-hoc row
      // writes nothing and is gone on the next load.
      // After the row's own values, in their order: positions are unique
      // per row.
      for (const v of valuesOf.all(row.id) as Array<{ id: string; position: number }>) {
        moveValue.run(existing, (lastPosition.get(existing) as number) + 1, v.id)
        movedValues.push({ valueId: v.id, fromRowId: row.id, fromPosition: v.position, toRowId: existing })
      }
    }
  }
  ctx.requestOrgSync()
  return { key, definitionId, definitionCreated: !existed, relinkedRowIds, movedValues }
}

/** Put back exactly what `promoteAdhocKey` changed. */
export function unpromoteAdhocKey(ctx: Ctx, receipt: PromotedAdhocKey): void {
  const { db } = ctx
  const now = clockNow()
  const unlink = db.prepare('UPDATE block_properties SET property_id = NULL, updated_at = ? WHERE id = ?')
  for (const id of receipt.relinkedRowIds) unlink.run(now, id)
  const moveValue = db.prepare('UPDATE block_property_values SET property_id = ?, position = ? WHERE id = ?')
  for (const m of receipt.movedValues) moveValue.run(m.fromRowId, m.fromPosition, m.valueId)
  // A definition this created has no reason to outlive it.
  if (receipt.definitionCreated) {
    db.prepare('INSERT OR REPLACE INTO trash (block_id, trashed_at) VALUES (?, ?)').run(receipt.definitionId, now)
  }
  ctx.requestOrgSync()
}

/**
 * A definition back from the trash takes back the keys a load would give it
 * (21830861): a key typed outside Aleph, or written by its slug before
 * backlog #1366, that a load read as ad hoc while it was in the trash. Each
 * such row becomes
 * the field's again, as a load reads it: keyed by the definition's name, a
 * tag's where a tag of the block binds it. A block that holds a row of the
 * field already takes the values into it, after its own.
 */
export function rebindKeysTo(ctx: Ctx, definitionId: string): void {
  const { db } = ctx
  const live = statement(db, 'SELECT pd.id, b.content FROM property_definitions pd CROSS JOIN blocks b ON b.id = pd.id WHERE pd.id NOT IN (SELECT block_id FROM trash)')
    .all() as Array<{ id: string; content: string }>
  const name = live.find((d) => d.id === definitionId)?.content
  if (name === undefined) return
  const ids = new Set(live.map((d) => d.id))
  const slugToIds = new Map<string, string[]>()
  for (const d of live) {
    const slug = slugifyPropertyName(d.content)
    if (slug !== null) slugToIds.set(slug, [...(slugToIds.get(slug) ?? []), d.id])
  }
  // A row keyed by the name already goes first: the rows after it join it.
  const rows = (statement(db, 'SELECT id, block_id, key FROM block_properties WHERE property_id IS NULL').all() as Array<{ id: string; block_id: string; key: string }>)
    .filter((r) => resolveDrawerKey(r.key, ids, slugToIds) === definitionId)
    .sort((a, b) => Number(b.key === name) - Number(a.key === name))
  if (rows.length === 0) return
  const now = clockNow()
  const tagged = statement(
    db,
    'SELECT EXISTS(SELECT 1 FROM block_tags bt JOIN tag_properties tp ON tp.tag = bt.tag WHERE bt.block_id = ? AND tp.property_id = ?)',
    { pluck: true },
  )
  const own = statement(db, 'SELECT id FROM block_properties WHERE block_id = ? AND property_id = ?', { pluck: true })
  const relink = statement(db, 'UPDATE block_properties SET key = ?, property_id = ?, source = ?, updated_at = ? WHERE id = ?')
  const unhide = statement(db, 'DELETE FROM block_hidden_fields WHERE block_id = ? AND property_id = ?')
  for (const row of rows) {
    const existing = own.get(row.block_id, definitionId) as string | undefined
    if (existing === undefined) {
      relink.run(name, definitionId, tagged.get(row.block_id, definitionId) === 1 ? 'tag' : 'adhoc', now, row.id)
    } else {
      moveFieldValues(db, row.id, existing)
    }
    // A field that holds a value is shown (P3): a mark that hid it goes.
    unhide.run(row.block_id, definitionId)
  }
  ctx.requestOrgSync()
}

/** The keys nodes hold with no definition behind them, by name: a search's Property list offers them (docs/plans/ad-hoc-keys.md, step 3). */
export function bareKeys(ctx: Ctx): string[] {
  return statement(
    ctx.db,
    'SELECT DISTINCT key FROM block_properties WHERE property_id IS NULL AND block_id NOT IN (SELECT block_id FROM trash) ORDER BY key COLLATE NOCASE',
    { pluck: true },
  ).all() as string[]
}

/** A property made by its name, with the keys nodes hold under it taken in as a load reads them (docs/plans/ad-hoc-keys.md). */
export function newProperty(ctx: Ctx, name: string, propType: string, multi: boolean): PropertyDefinition {
  const def = createPropertyDefinition(ctx, name, propType, multi)
  rebindKeysTo(ctx, def.id)
  return def
}
