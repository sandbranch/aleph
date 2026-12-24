import type { Database } from 'better-sqlite3'

// The nodes with an icon, by a partial index (docs/plans/page-icons-and-covers.md;
// macedotavares/aleph-backlog#1868). Every window reads every node's icon at
// its first paint and again when a look changes (`list_node_icons`), which
// read `blocks` whole: at a million blocks, a scan at every launch for the
// few rows that have one. The index holds those rows alone, the id beside
// the icon so the read needs no row of the table.

export function v65(db: Database): void {
  db.exec('CREATE INDEX IF NOT EXISTS idx_blocks_icon ON blocks(icon, id) WHERE icon IS NOT NULL')
}
