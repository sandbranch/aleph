// A row's text kept beside it as a copy (EA13b, docs/plans/ea13-devices-in-sync.md,
// §5). Where two devices changed a row's text apart, the device whose text
// the merge wrote over keeps it in a new row just after the row; where the
// row was being typed in when another device's text came, the typing stands
// and that text is kept the same way. The copy's first child says where it
// came from, as a live reload keeps the file's (LR1).
//
// Only a plain row is copied. A tag's, a field's or an option's name copied
// beside it would make another tag, field or option; a day's title is its
// date. History keeps the text that lost for those.

import { LIBRARY_BLOCK_ID, PROPERTIES_BLOCK_ID, TAGS_BLOCK_ID, generateKeyBetween, now } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { createBlock } from './block-edits.js'
import { type Ctx } from './context.js'
import { positionAfterLast, positionBeforeFirst } from './positions.js'
import { isPropertyDefinition } from './properties-anchor.js'
import { calendarDepth } from './rows-clipboard.js'
import { isTagBlock } from './tag-routing.js'

/** The copy's first child: the device whose text it holds, when, and whose edit the row kept. */
export function copyNote(device: string, at: number, kept: string): string {
  const time = new Date(at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })
  return `Changed on ${device} at ${time}. The node above keeps the edit from ${kept}.`
}

/** `text` kept just after `blockId` as a row of its own, `note` under it; the copy's id, or null for a block not copied. */
export function keepTextCopy(ctx: Ctx, blockId: string, text: string, note: string): string | null {
  const { db } = ctx
  const kind = statement(db, 'SELECT kind FROM blocks WHERE id = ?', { pluck: true }).get(blockId) as string | null | undefined
  if (kind !== null || text.trim() === '') return null
  if (isTagBlock(ctx, blockId) || isPropertyDefinition(db, blockId) || calendarDepth(db, blockId) !== null) return null
  const place = statement(
    db,
    `SELECT parent_id, position FROM placements WHERE block_id = ? AND parent_id IS NOT NULL AND parent_id != '${LIBRARY_BLOCK_ID}' ORDER BY rowid LIMIT 1`,
  ).get(blockId) as { parent_id: string; position: string } | undefined
  let parent: string
  let position: string
  if (place === undefined) {
    // A page the Library alone holds: the copy is its first row.
    parent = blockId
    position = positionBeforeFirst(db, blockId)
  } else {
    // Under a tag's or a field's own rows, a row is a tag's template or an option.
    const parentKind = statement(db, 'SELECT kind FROM blocks WHERE id = ?', { pluck: true }).get(place.parent_id) as string | null | undefined
    if (parentKind !== null || place.parent_id === TAGS_BLOCK_ID || place.parent_id === PROPERTIES_BLOCK_ID) return null
    const next = statement(db, 'SELECT MIN(position) FROM placements WHERE parent_id = ? AND position > ?', { pluck: true }).get(place.parent_id, place.position) as
      | string
      | null
    parent = place.parent_id
    try {
      position = generateKeyBetween(place.position, next)
    } catch {
      // why: a key fractional-indexing refuses to parse: the copy ends the list.
      position = positionAfterLast(db, parent)
    }
  }
  const copy = createBlock(ctx, text, null, parent, position)
  createBlock(ctx, note, null, copy.block.id, generateKeyBetween(null, null))
  return copy.block.id
}

/**
 * Another device's text for `blockId`, kept beside it: the row was being
 * typed in when that text came, and the typing stands (EA13b, §5).
 */
export function keepOtherDeviceText(ctx: Ctx, blockId: string, text: string): string | null {
  const from = ctx.devices?.textFrom(blockId) ?? { by: 'another device', at: now() }
  return keepTextCopy(ctx, blockId, text, copyNote(from.by, from.at, ctx.devices?.name ?? 'this device'))
}
