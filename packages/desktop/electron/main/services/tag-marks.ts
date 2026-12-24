// A tag marked in Settings as the one a kind of block takes as it's made:
// the clippings' (`tag_clippings`, Settings › PDFs). It is kept by the tag
// block's id and written to that tag's drawer (`:CLIPPINGS: on`), so the file
// carries it. One at most: a file with the key on several tags (an edit
// outside Aleph) reads as the first under Tags, and the next choice clears
// the rest.

import { TAGS_BLOCK_ID } from '@aleph/org'
import type { NamedTag } from '@aleph/shared'
import { AppError, type Ctx } from './context.js'
import { now as clockNow } from '@aleph/shared/clock'

type MarkTable = 'tag_clippings'

export function assertTag(ctx: Ctx, tagId: string): void {
  const isTag = ctx.db
    .prepare('SELECT EXISTS(SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?)')
    .pluck()
    .get(tagId, TAGS_BLOCK_ID) as number
  if (isTag !== 1) throw AppError.notFound(tagId)
}

/** The marked tag, or null: the first live tag under Tags with the key. */
export function getMarkedTag(ctx: Ctx, table: MarkTable): NamedTag | null {
  const row = ctx.db
    .prepare(
      `SELECT b.id AS tagId, b.content AS name FROM ${table} t JOIN blocks b ON b.id = t.tag_id ` +
        'JOIN placements p ON p.block_id = t.tag_id ' +
        "WHERE p.parent_id = ? AND b.content != '' AND b.id NOT IN (SELECT block_id FROM trash) " +
        'ORDER BY p.position ASC LIMIT 1',
    )
    .get(TAGS_BLOCK_ID) as NamedTag | undefined
  return row ?? null
}

/** Mark a tag, or none. Every other tag loses the key. */
export function setMarkedTag(ctx: Ctx, table: MarkTable, tagId: string | null): void {
  if (tagId !== null) assertTag(ctx, tagId)
  const had = ctx.db.prepare(`SELECT tag_id FROM ${table}`).pluck().all() as string[]
  const after = tagId === null ? [] : [tagId]
  if (had.length === after.length && had.every(id => after.includes(id))) return
  const now = clockNow()
  ctx.db.transaction(() => {
    ctx.db.prepare(`DELETE FROM ${table}`).run()
    if (tagId !== null) ctx.db.prepare(`INSERT INTO ${table} (tag_id) VALUES (?)`).run(tagId)
    // Each tag whose drawer gains or loses the key is edited.
    const touch = ctx.db.prepare('UPDATE blocks SET updated_at = ? WHERE id = ?')
    for (const id of new Set([...had, ...after])) touch.run(now, id)
  })()
  ctx.requestOrgSync()
}
