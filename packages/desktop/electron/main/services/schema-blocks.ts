// Which blocks are schema, and why the Library never lists them.
//
// A tag block and a property definition are configuration. They have a home —
// the Tags and Properties anchors — and the Library's child list is for the
// user's entries.
//
// They kept arriving there anyway. `convertToClone` grants Library citizenship
// to whatever a reference points at, and binding a property into a tag's
// `Fields` container is exactly that: a reference to the definition. So the
// real workspace listed `difficulty` and `company` among 456 Library children.
//
// What this does NOT touch: the properties table. That reads
// `block_properties` / `property_definitions`, which know nothing about
// placements, so a property goes on rendering everywhere it is used —
// including on blocks that live under Library.
//
// Option blocks under a definition are deliberately absent from the rule. A
// fixed property's options are value nodes (`Portugal` under `country`), and
// the user expects to find those in the Library like any other block.

import type { Database } from 'better-sqlite3'
import { FIELDS_KIND, LIBRARY_BLOCK_ID, TAGS_BLOCK_ID, TEMPLATE_KIND } from '@aleph/org'
import { statement } from '../db/statements.js'

/**
 * True for a tag block, a property definition, or a tag's `Fields` /
 * `Template` container.
 *
 * The three tests are positional, by definition table, and by kind, in that
 * order — each is the reliable answer for its own case. A tag block is known
 * only by where it sits; a definition only by its row; a container only by the
 * `:KIND:` that survives a rename in Emacs.
 */
export function isSchemaBlock(db: Database, blockId: string): boolean {
  const row = statement(
    db,
    'SELECT EXISTS(SELECT 1 FROM placements WHERE block_id = ? AND parent_id = ?) ' +
      '     + EXISTS(SELECT 1 FROM property_definitions WHERE id = ?) ' +
      '     + EXISTS(SELECT 1 FROM blocks WHERE id = ? AND kind IN (?, ?)) AS n',
  ).get(blockId, TAGS_BLOCK_ID, blockId, blockId, FIELDS_KIND, TEMPLATE_KIND) as { n: number }
  return row.n > 0
}

/**
 * Drop the Library placement of every schema block: configuration has no
 * Library entry, whatever the file places there. Idempotent, run on every
 * load.
 *
 * The `HAVING COUNT(*) > 1` guard is what makes this safe to run blind: a
 * block is only unfiled when it has somewhere else to be. A definition whose
 * only placement was the Library one would otherwise vanish from the tree, and
 * the serializer writes what is reachable from Root.
 */
export function dropSchemaBlocksFromLibrary(db: Database, among?: readonly string[]): void {
  // A reload's (EA11): the blocks it touched.
  const candidates = (
    among === undefined
      ? (statement(
          db,
          'SELECT p.block_id AS block_id FROM placements p ' +
            'WHERE p.parent_id = ? ' +
            '  AND p.block_id IN (SELECT block_id FROM placements GROUP BY block_id HAVING COUNT(*) > 1)',
        )
          .all(LIBRARY_BLOCK_ID) as Array<{ block_id: string }>)
      : (statement(
          db,
          'SELECT p.block_id AS block_id FROM placements p ' +
            'WHERE p.parent_id = ? AND p.block_id IN (SELECT value FROM json_each(?)) ' +
            '  AND (SELECT COUNT(*) FROM placements q WHERE q.block_id = p.block_id) > 1',
        )
          .all(LIBRARY_BLOCK_ID, JSON.stringify(among)) as Array<{ block_id: string }>)
  ).map(r => r.block_id)

  if (candidates.length === 0) return

  const drop = statement(db, 'DELETE FROM placements WHERE block_id = ? AND parent_id = ?')
  for (const blockId of candidates) {
    if (isSchemaBlock(db, blockId)) drop.run(blockId, LIBRARY_BLOCK_ID)
  }
}
