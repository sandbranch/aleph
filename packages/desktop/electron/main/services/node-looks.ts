// A node's look (docs/plans/page-icons-and-covers.md): its icon, the emoji
// drawn before its name, and its cover, the picture across its page's top,
// a file in the workspace's `assets/`. Kept on the block's row and written
// to its drawer as `:ICON:` and `:COVER:`. A tag, a field's definition, the
// anchors that hold them, a Calendar node (the Calendar, a year, a month, a
// day) and an image or video node take neither: the setters refuse them,
// and a look written on one by hand is kept in the file and drawn nowhere.

import type { Database } from 'better-sqlite3'
import { TAGS_BLOCK_ID, figureKindOf, parseNodeIcon, takesLookFacts, type NodeCover, type NodeIconEntry, now } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { soleFilePath } from './asset-links.js'
import { AppError, type Ctx } from './context.js'

/** A node's icon and cover, each absent when unset. */
interface NodeLook {
  icon?: string
  cover?: NodeCover
}

/** A cover's path: one file directly in `assets/`, never outside it. */
const COVER_PATH = /^assets\/(?!\.\.?$)[^/\\]+$/u

/** Whether `id` names a node that takes an icon and a cover (`takesLookFacts`). */
export function takesLook(db: Database, id: string): boolean {
  const content = statement(db, 'SELECT content FROM blocks WHERE id = ?', { pluck: true }).get(id) as string | undefined
  if (content === undefined) return false
  return takesLookFacts({
    id,
    tag: statement(db, 'SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?').get(id, TAGS_BLOCK_ID) !== undefined,
    definition: statement(db, 'SELECT 1 FROM property_definitions WHERE id = ?').get(id) !== undefined,
    file: soleFilePath(content),
  })
}

/**
 * The look a node shows, from its row's `icon` and `cover` as the statement
 * reading the block read them: none on a node that takes none, whatever its
 * drawer holds. A node with neither, most of them, costs no statement: a
 * read of its own for every block a window asks for was one more statement a
 * row (macedotavares/aleph-backlog#1868).
 */
export function nodeLookOf(db: Database, id: string, row: { icon: string | null; cover: string | null }): NodeLook {
  if ((row.icon === null && row.cover === null) || !takesLook(db, id)) return {}
  return { ...(row.icon === null ? {} : { icon: row.icon }), ...(row.cover === null ? {} : { cover: { path: row.cover } }) }
}

/**
 * Every live node's icon, by its id: the one map the renderer draws a name's
 * icon from, wherever the name shows (a row, a pill, a crumb, a tab). The
 * nodes that take none are left out, whatever their drawers hold.
 */
export function listNodeIcons(db: Database): NodeIconEntry[] {
  const rows = statement(db, 'SELECT id, icon FROM blocks WHERE icon IS NOT NULL AND id NOT IN (SELECT block_id FROM trash)').all() as NodeIconEntry[]
  return rows.filter((r) => takesLook(db, r.id))
}

/** The node behind `id`, refused when it takes no look. */
function lookingNode(db: Database, id: string): void {
  if (statement(db, 'SELECT 1 FROM blocks WHERE id = ?').get(id) === undefined) throw AppError.notFound(id)
  if (!takesLook(db, id)) throw AppError.invalidInput('a tag, a field, a Calendar node and an image or video take no icon or cover')
}

/** Sets a node's icon to `icon`, one emoji, or takes it away with null. */
export function setNodeIcon(ctx: Ctx, id: string, icon: string | null): void {
  const db = ctx.db
  lookingNode(db, id)
  const value = parseNodeIcon(icon)
  if (icon !== null && value === null) throw AppError.invalidInput('an icon is an emoji')
  if (value !== null && /\s/u.test(value)) throw AppError.invalidInput('an icon is one emoji')
  statement(db, 'UPDATE blocks SET icon = ?, updated_at = ? WHERE id = ?').run(value, now(), id)
  ctx.requestOrgSync()
}

/** Sets a node's cover to the picture at `path` in `assets/`, or takes it away with null. */
export function setNodeCover(ctx: Ctx, id: string, path: string | null): void {
  const db = ctx.db
  lookingNode(db, id)
  if (path !== null && (!COVER_PATH.test(path) || figureKindOf(path) !== 'image')) throw AppError.invalidInput('a cover is a picture in assets/')
  statement(db, 'UPDATE blocks SET cover = ?, updated_at = ? WHERE id = ?').run(path, now(), id)
  ctx.requestOrgSync()
}

/**
 * Where a cover's band stands on its picture (part 3b, Reposition): from 0,
 * the picture's top, to 100, its bottom; null for its centre, where a new
 * cover starts. Kept per block and path, as an image's width is
 * (`asset-widths.ts`): out of the file, in the index with a copy in
 * `.aleph/cover-positions.json`. A cover changed and changed back finds its
 * place again.
 */
export function getCoverPosition(ctx: Ctx, blockId: string, path: string): number | null {
  const y = statement(ctx.db, 'SELECT y FROM cover_positions WHERE block_id = ? AND path = ?', { pluck: true }).get(blockId, path) as number | undefined
  return y ?? null
}

/** Keeps a cover's place, to a tenth of a percent; null puts it back at the centre. Like a width's, the write asks for the sync. */
export function setCoverPosition(ctx: Ctx, blockId: string, path: string, y: number | null): void {
  const db = ctx.db
  lookingNode(db, blockId)
  if (!COVER_PATH.test(path)) throw AppError.invalidInput('a cover is a picture in assets/')
  if (y === null) {
    statement(db, 'DELETE FROM cover_positions WHERE block_id = ? AND path = ?').run(blockId, path)
  } else {
    if (!Number.isFinite(y) || y < 0 || y > 100) throw AppError.invalidInput('a cover’s place is from 0 to 100')
    statement(
      db,
      `INSERT INTO cover_positions (block_id, path, y, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(block_id, path) DO UPDATE SET y = excluded.y, updated_at = excluded.updated_at`,
    ).run(blockId, path, Math.round(y * 10) / 10, now())
  }
  ctx.requestOrgSync()
}
