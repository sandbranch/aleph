// Anchor seeding — a faithful port of src-tauri/src/db/seed.rs.
//
// The seven anchors have hardcoded UUIDs and fixed positions in the tree. They
// are restored from trash unconditionally on every run: an anchor must never
// stay deleted.
//
// The ids live in `@aleph/shared` and reach here through `@aleph/org`. They
// used to be declared in this file as well, which meant adding an anchor
// would have meant writing the same uuid into four files.

import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { ANCHOR_LABELS, now as clockNow } from '@aleph/shared'
import {
  ANCHOR_IDS,
  DAYS_BLOCK_ID,
  FAVORITES_BLOCK_ID,
  HOME_BLOCK_ID,
  LIBRARY_BLOCK_ID,
  PROPERTIES_BLOCK_ID,
  ROOT_BLOCK_ID,
  TAGS_BLOCK_ID,
} from '@aleph/org'
import { statement } from './statements.js'

export { LIBRARY_BLOCK_ID }

/**
 * The heading text an anchor gets when it is CREATED.
 *
 * Only then. The org file wins afterwards — the Favorites anchor in the real
 * workspace carries empty content and a plain `** Favorites` block sits beside
 * it, and renaming the anchor to match would put two identical headings in the
 * user's file over something they never asked for.
 */
export { ANCHOR_LABELS }

/**
 * Every anchor below Root: its one legal parent, and its position there.
 * Tags and Properties sit with the others, each a section of its own
 * (2026-10-14).
 */
const CHILD_ANCHORS: ReadonlyArray<readonly [string, string, string]> = [
  // Home is Root's first child, the first thing in the file (O7). 'Zz' sorts
  // before 'a0', where a loaded file puts Root's first child.
  [HOME_BLOCK_ID, ROOT_BLOCK_ID, 'Zz'],
  [LIBRARY_BLOCK_ID, ROOT_BLOCK_ID, 'a0'],
  [DAYS_BLOCK_ID, ROOT_BLOCK_ID, 'a1'],
  [TAGS_BLOCK_ID, ROOT_BLOCK_ID, 'a2'],
  [PROPERTIES_BLOCK_ID, ROOT_BLOCK_ID, 'a3'],
  [FAVORITES_BLOCK_ID, ROOT_BLOCK_ID, 'a4'],
]

export function seedIfNeeded(db: Database): void {
  // Anchors must never stay deleted.
  statement(db, `DELETE FROM trash WHERE block_id IN (${ANCHOR_IDS.map(() => '?').join(', ')})`).run(...ANCHOR_IDS)

  const existing = statement(db, 'SELECT COUNT(*) AS n FROM blocks WHERE id = ?').get(ROOT_BLOCK_ID) as {
    n: number
  }

  if (existing.n > 0) {
    ensureSeedPlacements(db)
    return
  }

  const now = clockNow()
  const insert = statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
  for (const id of ANCHOR_IDS) insert.run(id, ANCHOR_LABELS[id] ?? '', now, now)

  ensureSeedPlacements(db)
}

/**
 * Guarantee every child anchor exists as a block and sits at its one legal
 * parent.
 *
 * Runs after the org load, which rebuilds `placements` from the file, so an
 * anchor moved or deleted in Emacs goes back. The placement is UPDATED in
 * place: `placements`
 * children reference the parent BLOCK, so the subtree rides along untouched. A
 * delete-and-insert would have taken it with them.
 */
function ensureSeedPlacements(db: Database): void {
  const now = clockNow()

  // Root must exist first — it is the foreign-key target for the rest.
  statement(db, "INSERT OR IGNORE INTO blocks (id, content, type, created_at, updated_at) VALUES (?, 'Root', NULL, ?, ?)").run(ROOT_BLOCK_ID, now, now)

  const insertBlock = statement(db, 'INSERT OR IGNORE INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
  const findPlacement = statement(db, 'SELECT id FROM placements WHERE block_id = ? AND parent_id = ?')
  const insertPlacement = statement(db, 'INSERT INTO placements (id, block_id, parent_id, position, created_at) VALUES (?, ?, ?, ?, ?)')
  // One anchor, one placement. A second one would render the anchor twice and
  // make the serializer emit its whole subtree as a clone link.
  const dropElsewhere = statement(db, 'DELETE FROM placements WHERE block_id = ? AND (parent_id IS NULL OR parent_id != ?)')
  const movePlacement = statement(db, 'UPDATE placements SET parent_id = ?, position = ? WHERE id = ?')
  const findAnywhere = statement(db, 'SELECT id FROM placements WHERE block_id = ? ORDER BY created_at ASC LIMIT 1')
  const setPosition = statement(db, 'UPDATE placements SET position = ? WHERE id = ? AND position != ?')

  for (const [blockId, parentId, position] of CHILD_ANCHORS) {
    insertBlock.run(blockId, ANCHOR_LABELS[blockId] ?? '', now, now)

    const here = findPlacement.get(blockId, parentId) as { id: string } | undefined
    if (here === undefined) {
      const misplaced = findAnywhere.get(blockId) as { id: string } | undefined
      if (misplaced !== undefined) movePlacement.run(parentId, position, misplaced.id)
      else insertPlacement.run(randomUUID(), blockId, parentId, position, now)
    } else {
      // At its own key: the folder of org files writes each anchor in a file
      // of its own, read in one order (EA12a), which these keys hold.
      setPosition.run(position, here.id, position)
    }
    dropElsewhere.run(blockId, parentId)
  }
}
