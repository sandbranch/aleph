// The width an image row was resized to (A2, docs/plans/attachments.md):
// kept in the index beside the graph's node positions (decided 2026-10-02),
// never written to the org file. Kept across loads and carried into a
// rebuilt index (open-workspace.ts, LocalState), with a copy in the folder's
// `.aleph/image-widths.json` that a change reaches a second later (V2,
// workspace-files.ts).

import type { Ctx } from './context.js'
import { now } from '@aleph/shared/clock'

/** The saved width for this image in this block, or null for the default
 *  size. Keyed by block AND path (V33): one row can hold several images,
 *  each resized on its own. */
export function getAssetWidth(ctx: Ctx, blockId: string, path: string): number | null {
  const row = ctx.db
    .prepare('SELECT width FROM asset_widths WHERE block_id = ? AND path = ?')
    .pluck()
    .get(blockId, path) as number | undefined
  return row ?? null
}

/**
 * Save the dragged width; null returns the image to the default size. The
 * write asks for the sync as every write does, so a width set alone reaches
 * this computer's log once the writes pause (backlog #80), as the Graph's
 * places do, and not at the next write of another kind.
 */
export function setAssetWidth(ctx: Ctx, blockId: string, path: string, width: number | null): void {
  if (width === null) {
    ctx.db.prepare('DELETE FROM asset_widths WHERE block_id = ? AND path = ?').run(blockId, path)
  } else {
    ctx.db
      .prepare(
        `INSERT INTO asset_widths (block_id, path, width, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT(block_id, path) DO UPDATE SET width = excluded.width, updated_at = excluded.updated_at`,
      )
      .run(blockId, path, Math.round(width), now())
  }
  ctx.requestOrgSync()
}
