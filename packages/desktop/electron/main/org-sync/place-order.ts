// The order of a node's places, which their placements' rowids hold: the
// writer writes a node's heading at its first place, and the canonical order
// reads them so after the Library (`services/node-places.ts`). A load makes
// them in the order the files hold them, and a reload puts a node's in again
// in the order its read gives (./reload-plan.ts). A node in the Trash takes
// the order its trash entry's lines give, which is the order the index made
// them in (backlog #1841).

import type { Database } from 'better-sqlite3'
import { present } from '@aleph/shared'
import { statement } from '../db/statements.js'
import { placeholders, quoteIdent } from '../db/sql.js'

type PlaceRow = Record<string, unknown> & { parent_id: string | null }

/**
 * `items` with those whose parent `named` names in its order, each in a slot
 * one of them held; the others keep theirs. With nothing named, `items`.
 */
export function inNamedOrder<T>(items: readonly T[], parentOf: (item: T) => string | null, named: readonly string[] | undefined): readonly T[] {
  if (named === undefined) return items
  const rank = (item: T) => named.indexOf(parentOf(item) ?? '')
  const ordered = items.filter((i) => rank(i) !== -1).sort((a, b) => rank(a) - rank(b))
  let next = 0
  return items.map((i) => (rank(i) === -1 ? i : present(ordered[next++])))
}

/** `id`'s placements put in again in the order `order` gives them, when it differs from theirs. */
export function putPlacesInOrder(db: Database, id: string, order: (rows: readonly PlaceRow[]) => readonly PlaceRow[]): void {
  const rows = statement(db, 'SELECT * FROM placements WHERE block_id = ? ORDER BY rowid').all(id) as PlaceRow[]
  const sorted = order(rows)
  if (sorted.every((r, i) => r === rows[i])) return
  const drop = statement(db, 'DELETE FROM placements WHERE id = ?')
  for (const r of rows) drop.run(r['id'])
  for (const r of sorted) {
    const cols = Object.keys(r)
    statement(db, `INSERT INTO placements (${cols.map(quoteIdent).join(', ')}) VALUES (${placeholders(cols.length)})`).run(...cols.map((c) => r[c]))
  }
}

/** A load's nodes in the Trash, each one's places in the order its entry names them (`graftTrash`'s `places`). */
export function keepEntryOrder(db: Database, places: ReadonlyMap<string, readonly string[]>): void {
  for (const [id, named] of places) putPlacesInOrder(db, id, (rows) => inNamedOrder(rows, (r) => r.parent_id, named))
}
