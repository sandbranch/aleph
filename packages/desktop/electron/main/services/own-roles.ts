// The tags and fields Aleph makes and relies on (CLAUDE.md, rule 12,
// docs/plans/own-tags-and-fields.md): #place and the places' part-of field,
// #page and a kept page's fields. Each is found by its role, `:ALEPH_ROLE:` in its
// drawer (`blocks.role`), so you can name it anything, at any moment, and
// what uses it keeps it. A role nothing carries yet goes to the tag or field
// with its first name (`OWN_TAGS`, `OWN_FIELDS`), made when missing, and
// stays with it through every rename. Which one carries a role is read in
// `own-role-reads.ts`; this file gives roles.

import { OWN_FIELDS, TAGS_BLOCK_ID, type OwnFieldRole, type OwnTagRole, now as clockNow } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { addTag } from './tag-edits.js'
import { createPropertyDefinition } from './property-definitions.js'
import { type Ctx } from './context.js'
import { ownFieldId, ownTagBlock, ownTagName } from './own-role-reads.js'

/**
 * Tags `blockId` with the tag carrying `role`. While none does, the tag
 * with its first name takes it (made by the tagging when missing). Its name.
 */
export function addOwnTag(ctx: Ctx, blockId: string, role: OwnTagRole): string {
  const name = ownTagName(ctx, role)
  addTag(ctx, blockId, name)
  if (ownTagBlock(ctx, role) === null) {
    const id = statement(
      ctx.db,
      'SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id AND p.parent_id = ? ' +
        'WHERE b.content = ? AND b.id NOT IN (SELECT block_id FROM trash) ORDER BY p.position LIMIT 1',
      { pluck: true },
    ).get(TAGS_BLOCK_ID, name) as string | undefined
    if (id !== undefined) setRole(ctx, id, role)
  }
  return name
}

/**
 * Gives `role` to the tag `tagId` alone, or to none: every other live tag
 * loses it. A replace hands it on, and its undo hands it back.
 */
export function setOwnTagRole(ctx: Ctx, role: OwnTagRole, tagId: string | null): void {
  const now = clockNow()
  ctx.db.transaction(() => {
    const had = statement(
      ctx.db,
      'SELECT b.id FROM blocks b JOIN placements p ON p.block_id = b.id AND p.parent_id = ? WHERE b.role = ? AND b.id NOT IN (SELECT block_id FROM trash)',
      { pluck: true },
    ).all(TAGS_BLOCK_ID, role) as string[]
    const clear = ctx.db.prepare('UPDATE blocks SET role = NULL, updated_at = ? WHERE id = ?')
    for (const id of had) if (id !== tagId) clear.run(now, id)
    if (tagId !== null && !had.includes(tagId)) ctx.db.prepare('UPDATE blocks SET role = ?, updated_at = ? WHERE id = ?').run(role, now, tagId)
  })()
  ctx.requestOrgSync()
}

/**
 * The field carrying `role`. While none does, the field with its first name
 * takes it, made with its type when missing.
 */
export function ownField(ctx: Ctx, role: OwnFieldRole): string {
  const found = ownFieldId(ctx, role)
  if (found !== null) return found
  const { name, type, multi } = OWN_FIELDS[role]
  const named = statement(
    ctx.db,
    'SELECT d.id FROM property_definitions d JOIN blocks b ON b.id = d.id ' +
      'WHERE b.content = ? AND d.id NOT IN (SELECT block_id FROM trash) ORDER BY b.created_at, d.id LIMIT 1',
    { pluck: true },
  ).get(name) as string | undefined
  const id = named ?? createPropertyDefinition(ctx, name, type, multi).id
  setRole(ctx, id, role)
  return id
}

/** Gives a tag or a field its role: its drawer gains the line, so it is edited. */
function setRole(ctx: Ctx, id: string, role: OwnTagRole | OwnFieldRole): void {
  ctx.db.prepare('UPDATE blocks SET role = ?, updated_at = ? WHERE id = ?').run(role, clockNow(), id)
  ctx.requestOrgSync()
}
