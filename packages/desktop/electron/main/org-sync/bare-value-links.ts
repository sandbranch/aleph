// A value line that is one link with no label, typed in a Properties outline
// in Emacs (`[[id:X]]`), reads as `[[id:X][]]`: an empty label, which follows
// the node's name. When no block has the id X there is no name to follow, and
// a node made for it would have none either. The line is then the text it was
// typed as, the way a bare link in a drawer value is read: a whole-line value
// whose block holds `[[id:X]]`, which the next save writes back as typed
// (CLAUDE.md, the file's rule 4: nothing the user typed is lost or rewritten).

import { randomUUID } from 'node:crypto'
import type { Database } from 'better-sqlite3'
import { statement } from '../db/statements.js'
import { stripOrgLinks } from '../services/org-links.js'
import type { BehindEntry } from '../services/labels-behind.js'

/**
 * Gives every unlabelled value naming `uuid` a block of its own holding the
 * line `[[id:uuid]]`, when no block has that id and no rename or trash gives
 * it a name. False when the id has a block, or a name from elsewhere, and
 * the caller makes its stub as for any value naming an unheaded block.
 */
export function keepBareValueAsText(db: Database, uuid: string, trashedSet: ReadonlySet<string>, behind?: ReadonlyMap<string, BehindEntry>): boolean {
  if (trashedSet.has(uuid) || behind?.has(uuid) === true) return false
  if (statement(db, 'SELECT 1 FROM blocks WHERE id = ?').get(uuid) !== undefined) return false
  const rows = statement(
    db,
    "SELECT v.id, b.created_at FROM block_property_values v JOIN block_properties p ON p.id = v.property_id JOIN blocks b ON b.id = p.block_id WHERE v.ref_block_id = ? AND v.value = ''",
  ).all(uuid) as Array<{ id: string; created_at: number }>
  if (rows.length === 0) return false
  const line = `[[id:${uuid}]]`
  for (const row of rows) {
    const made = randomUUID()
    // Its time is its holder's, which it can't be older than: the same at every read.
    statement(db, 'INSERT INTO blocks (id, content, type, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)').run(made, line, row.created_at, row.created_at)
    statement(db, 'UPDATE block_property_values SET value = ?, ref_block_id = ? WHERE id = ?').run(stripOrgLinks(line), made, row.id)
  }
  return true
}
