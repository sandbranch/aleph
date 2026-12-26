// Which rows a returning file brings back (#2019, docs/plans/returning-files.md, step 4).
//
// A version of a file Aleph wrote can come back over a newer one: a sync
// service's late copy, or a copy restored from a backup. The rows it writes
// in full that Aleph's own copy of the file lacks are the candidates, and the
// index says what each one is now. A row live anywhere stays where it lives.
// A row whose Trash entry it tops comes back through Restore, so the rows
// added under it and its last move stay. A row trashed inside another row's
// entry waits for that entry. A row the index no longer holds at all comes
// back from the file's text, through the reload by heading.

import type { Database } from 'better-sqlite3'
import { homeIdsNotIn } from '@aleph/org'
import { statement } from '../db/statements.js'

/** The rows a returning file brings back: the Trash entries it tops, and the rows deleted for good. */
export interface ReturningRows {
  restore: string[]
  graft: Set<string>
}

/** Whether the index holds a block, and whether a Trash entry holds it: its own (1), another's (0), or none (null). */
const STATE = 'SELECT EXISTS (SELECT 1 FROM blocks WHERE id = @id) AS held, ' + '(SELECT root_id IS NULL FROM trash WHERE block_id = @id) AS top'

/** The rows `file` brings back that the index no longer holds live; `copy` is Aleph's own last write of the file. */
export function returningRows(db: Database, file: string, copy: string | null): ReturningRows {
  const out: ReturningRows = { restore: [], graft: new Set() }
  const state = statement(db, STATE)
  for (const id of homeIdsNotIn(file, copy ?? '')) {
    const row = state.get({ id }) as { held: number; top: number | null }
    if (row.top === 1) out.restore.push(id)
    else if (row.top === null && row.held === 0) out.graft.add(id)
  }
  return out
}

/** Whether the index holds a block in a live place: held, and in no Trash entry. */
export function liveIn(db: Database): (id: string) => boolean {
  const live = statement(db, 'SELECT EXISTS (SELECT 1 FROM blocks WHERE id = @id) AND NOT EXISTS (SELECT 1 FROM trash WHERE block_id = @id)', { pluck: true })
  return (id) => live.get({ id }) === 1
}
